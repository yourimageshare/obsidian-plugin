/*
 * YourImageShare for Obsidian: paste or drop an image, upload it to yourimageshare.com, get a Markdown link.
 * Network use: only https://yourimageshare.com/api/widget, and only for images that you choose to upload. No telemetry.
 */
'use strict';
const { Plugin, PluginSettingTab, Setting, Modal, Notice, TFile, requestUrl } = require('obsidian');

const API = 'https://yourimageshare.com/api/widget';
const MAX_BYTES = 90 * 1024 * 1024;
const MAX_HISTORY = 200;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic' };
const DEFAULTS = { mode: 'ask', key: '', visibility: 'unlisted', original: false, history: [] };

const extOf = (name) => { const m = /\.([a-z0-9]+)$/i.exec(name || ''); return m ? m[1].toLowerCase() : ''; };
const extFor = (file) => TYPES[extOf(file.name)] ? extOf(file.name) : (Object.keys(TYPES).find((e) => TYPES[e] === file.type) || '');
const altText = (name) => (name || 'image').replace(/\.[a-z0-9]+$/i, '').replace(/[[\]\\|]/g, ' ').trim() || 'image';
const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };

/** multipart/form-data as an ArrayBuffer: requestUrl does not accept FormData */
function multipart(fields, name, type, data) {
  const edge = '----yis' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const enc = new TextEncoder();
  let head = '';
  for (const k of Object.keys(fields)) head += '--' + edge + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + fields[k] + '\r\n';
  head += '--' + edge + '\r\nContent-Disposition: form-data; name="uploads"; filename="' + name.replace(/["\r\n\\]/g, '_') + '"\r\nContent-Type: ' + type + '\r\n\r\n';
  const a = enc.encode(head), b = new Uint8Array(data), c = enc.encode('\r\n--' + edge + '--\r\n');
  const out = new Uint8Array(a.length + b.length + c.length);
  out.set(a, 0); out.set(b, a.length); out.set(c, a.length + b.length);
  return { body: out.buffer, contentType: 'multipart/form-data; boundary=' + edge };
}

class YourImageSharePlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    if (!Array.isArray(this.settings.history)) this.settings.history = [];
    this.addSettingTab(new SettingsTab(this.app, this));
    this.registerEvent(this.app.workspace.on('editor-paste', (evt, editor, info) => this.onFiles(evt, evt.clipboardData, editor, info)));
    this.registerEvent(this.app.workspace.on('editor-drop', (evt, editor, info) => this.onFiles(evt, evt.dataTransfer, editor, info)));
    this.addCommand({ id: 'upload-note-images', name: 'Upload the images in this note', editorCallback: (editor, info) => this.uploadNote(info.file) });
    this.addCommand({ id: 'show-uploads', name: 'Show my uploads', callback: () => new HistoryModal(this.app, this).open() });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (!(file instanceof TFile) || !TYPES[file.extension.toLowerCase()]) return;
      menu.addItem((i) => i.setTitle('Upload to YourImageShare and copy link').setIcon('upload').onClick(() => this.uploadAndCopy(file)));
    }));
  }

  save() { return this.saveData(this.settings); }

  /** Paste or drop. Everything up to preventDefault() must run in the same tick. */
  onFiles(evt, transfer, editor, info) {
    if (evt.defaultPrevented || this.settings.mode === 'off' || !transfer || !info || !info.file) return;
    const files = Array.from(transfer.files || []);
    // only when every file is an image; text with a picture of it (Word, Excel) stays with Obsidian
    if (!files.length || !files.every((f) => extFor(f)) || Array.from(transfer.types || []).includes('text/plain')) return;
    evt.preventDefault();
    if (evt.type === 'drop' && typeof editor.posAtMouse === 'function') editor.setCursor(editor.posAtMouse(evt));
    const note = info.file;
    if (this.settings.mode === 'upload') return this.insert(files, editor, note, true);
    new AskModal(this.app, files.length, async (upload, always) => {
      if (always) { this.settings.mode = upload ? 'upload' : 'off'; await this.save(); }
      await this.insert(files, editor, note, upload);
    }).open();
  }

  async insert(files, editor, note, upload) {
    for (const file of files) {
      const name = file.name || 'image.' + extFor(file);
      const token = '![Uploading ' + altText(name) + ' ' + Math.random().toString(36).slice(2, 8) + '…]()';
      editor.replaceSelection(token + (files.length > 1 ? '\n' : ''));
      let data = null, text = '';
      try {
        data = await file.arrayBuffer();
        if (!upload) {
          text = await this.keep(name, data, note);
        } else {
          const up = await this.upload(name, extFor(file), data);
          text = '![' + altText(name) + '](' + up.src + ')';
        }
      } catch (e) {
        if (upload && data) {
          // the picture is never lost: it goes into the vault, as without the plugin
          new Notice('Upload failed: ' + e.message + '\nThe image is now in your vault.', 8000);
          try { text = await this.keep(name, data, note); } catch (e2) { new Notice('The image could not be saved: ' + e2.message, 8000); }
        } else {
          new Notice('The image could not be added: ' + e.message, 8000);
        }
      }
      await this.swap(editor, note, token, text);
    }
  }

  /** Replace the placeholder: in the open editor, or in the file when another note is open now. */
  async swap(editor, note, token, text) {
    const all = editor.getValue(), at = all.indexOf(token);
    if (at !== -1) { editor.replaceRange(text, editor.offsetToPos(at), editor.offsetToPos(at + token.length)); return; }
    await this.app.vault.process(note, (t) => t.split(token).join(text));
  }

  async keep(name, data, note) {
    const path = await this.app.fileManager.getAvailablePathForAttachment(name, note.path);
    const file = await this.app.vault.createBinary(path, data);
    const link = this.app.fileManager.generateMarkdownLink(file, note.path);
    return link.startsWith('!') ? link : '!' + link;
  }

  async upload(name, ext, data) {
    if (data.byteLength > MAX_BYTES) throw new Error('the file is larger than 90 MB.');
    const fields = { client: 'obsidian', visibility: this.settings.visibility };
    if (this.settings.original) fields.keep_original = '1';
    const form = multipart(fields, extOf(name) ? name : name + '.' + ext, TYPES[ext], data);
    const headers = { Accept: 'application/json' };
    if (this.settings.key.trim()) headers['X-API-Key'] = this.settings.key.trim();
    let res;
    try {
      res = await requestUrl({ url: API, method: 'POST', contentType: form.contentType, headers, body: form.body, throw: false });
    } catch (e) { throw new Error('no connection to yourimageshare.com.'); }
    if (res.status === 451) throw new Error('YourImageShare is not available in your region.');
    let j = null;
    try { j = JSON.parse(res.text); } catch (e) {}
    if (!j || j.type !== 'success' || !j.data || !/^https:\/\//.test(j.data.src || '')) {
      const m = j && j.errors ? (typeof j.errors === 'string' ? j.errors : Object.values(j.errors).join(' ')) : 'the server answered ' + res.status + '.';
      throw new Error(m);
    }
    this.settings.history.unshift({ name, src: j.data.src, page: j.data.direct || '', del: j.data.delete_url || '', at: Date.now() });
    this.settings.history.length = Math.min(this.settings.history.length, MAX_HISTORY);
    await this.save();
    return j.data;
  }

  async uploadAndCopy(file) {
    const wait = new Notice('Uploading ' + file.name + '…', 0);
    try {
      const up = await this.upload(file.name, file.extension.toLowerCase(), await this.app.vault.readBinary(file));
      await navigator.clipboard.writeText(up.src);
      new Notice('Link copied.');
    } catch (e) { new Notice('Upload failed: ' + e.message, 8000); }
    wait.hide();
  }

  /** ![[a.png]], ![[a.png|300]], ![alt](a.png) in one note -> links. The local files stay in the vault. */
  async uploadNote(note) {
    if (!note) return;
    const cache = this.app.metadataCache.getFileCache(note), found = new Map();
    for (const e of (cache && cache.embeds) || []) {
      const f = this.app.metadataCache.getFirstLinkpathDest(decode(e.link).split('#')[0], note.path);
      if (f instanceof TFile && TYPES[f.extension.toLowerCase()]) { if (!found.has(f)) found.set(f, new Set()); found.get(f).add(e.original); }
    }
    if (!found.size) { new Notice('This note has no local images.'); return; }
    new ConfirmModal(this.app, found.size, async () => {
      let done = 0;
      for (const [f, originals] of found) {
        try {
          const up = await this.upload(f.name, f.extension.toLowerCase(), await this.app.vault.readBinary(f));
          await this.app.vault.process(note, (t) => {
            for (const o of originals) {
              const size = /\|\s*(\d+(?:x\d+)?)\s*(?:\]\]|\])/.exec(o);
              t = t.split(o).join('![' + altText(f.name) + (size ? '|' + size[1] : '') + '](' + up.src + ')');
            }
            return t;
          });
          done++;
        } catch (e) { new Notice(f.name + ': ' + e.message, 8000); break; }
      }
      new Notice(done + ' of ' + found.size + ' images uploaded. The files are still in your vault.', 6000);
    }).open();
  }
}

class AskModal extends Modal {
  constructor(app, count, done) { super(app); this.count = count; this.done = done; this.chosen = false; }
  onOpen() {
    this.titleEl.setText(this.count > 1 ? 'Upload ' + this.count + ' images?' : 'Upload this image?');
    this.contentEl.createEl('p', { text: 'Upload: the image goes to yourimageshare.com and everyone with the link can see it. Keep: the image stays in your vault.' });
    let always = false;
    new Setting(this.contentEl).setName('Do this every time').setDesc('You can change this in the settings.').addToggle((t) => t.onChange((v) => { always = v; }));
    const pick = (upload) => { this.chosen = true; this.close(); this.done(upload, always); };
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText('Keep in vault').onClick(() => pick(false)))
      .addButton((b) => b.setButtonText('Upload').setCta().onClick(() => pick(true)));
  }
  onClose() { this.contentEl.empty(); if (!this.chosen) { this.chosen = true; this.done(false, false); } }   // closed without an answer = keep
}

class ConfirmModal extends Modal {
  constructor(app, count, go) { super(app); this.count = count; this.go = go; }
  onOpen() {
    this.titleEl.setText('Upload ' + this.count + (this.count > 1 ? ' images?' : ' image?'));
    this.contentEl.createEl('p', { text: 'The images go to yourimageshare.com and everyone with a link can see them. The note gets the links. The files in your vault are not deleted.' });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton((b) => b.setButtonText('Upload').setCta().onClick(() => { this.close(); this.go(); }));
  }
  onClose() { this.contentEl.empty(); }
}

class HistoryModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; }
  onOpen() {
    this.titleEl.setText('My uploads');
    const list = this.plugin.settings.history;
    if (!list.length) { this.contentEl.createEl('p', { text: 'No uploads yet.' }); return; }
    this.contentEl.createEl('p', { text: 'The last ' + MAX_HISTORY + ' uploads from this vault. "Delete" opens the delete page in your browser.' });
    for (const u of list) {
      const s = new Setting(this.contentEl).setName(u.name).setDesc(new Date(u.at).toLocaleString());
      s.addButton((b) => b.setButtonText('Copy link').onClick(async () => { await navigator.clipboard.writeText(u.src); new Notice('Link copied.'); }));
      if (/^https:\/\/yourimageshare\.com\//.test(u.del)) s.addButton((b) => b.setButtonText('Delete').onClick(() => window.open(u.del)));
    }
  }
  onClose() { this.contentEl.empty(); }
}

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl: el, plugin } = this, s = plugin.settings;
    const set = (k) => async (v) => { s[k] = v; await plugin.save(); };
    el.empty();
    new Setting(el).setName('When you paste or drop an image').addDropdown((d) => d
      .addOptions({ ask: 'Ask each time', upload: 'Upload it', off: 'Keep it in the vault' }).setValue(s.mode).onChange(set('mode')));
    new Setting(el).setName('Visibility').setDesc('Everyone with the link can see the image in both cases. Unlisted and private images are not in our public gallery.').addDropdown((d) => d
      .addOptions({ unlisted: 'Unlisted', private: 'Private' }).setValue(s.visibility).onChange(set('visibility')));
    new Setting(el).setName('Original quality').setDesc('Keep the file as it is. Without this, images over 1 MB become WebP files at the same size in pixels.').addToggle((t) => t.setValue(s.original).onChange(set('original')));
    new Setting(el).setName('Upload-only key (optional)').setDesc('Uploads go into your account. Get the free key at yourimageshare.com, My account, API. The key is saved as plain text in your vault, so use only the upload-only key.')
      .addText((t) => { t.inputEl.type = 'password'; t.setPlaceholder('Empty = no account').setValue(s.key).onChange(set('key')); });
  }
}

module.exports = YourImageSharePlugin;
module.exports.default = YourImageSharePlugin;
