# YourImageShare for Obsidian

Paste or drop an image, upload it, and get a link in your note. It works without an account and without setup.

## What it does

- **Paste or drop an image:** choose *Upload* or *Keep in vault*. You can save your choice.
- **Upload the images in this note** (command): replaces local images with links. The files stay in your vault.
- **Upload to YourImageShare and copy link:** right-click an image file.
- **Show my uploads** (command): copy a link again, or open the delete page.

If an upload fails, the image goes into your vault, so you do not lose it.

## Network use and privacy

- The plugin connects only to `https://yourimageshare.com`, and only to upload an image that you choose. It sends no note text and no usage data.
- **Everyone with the link can see an uploaded image.** Do not upload private pictures.
- The links and delete links of your last 200 uploads, and your optional key, are saved in the plugin's `data.json` in your vault.
- Terms: https://yourimageshare.com/about/terms. Privacy: https://yourimageshare.com/about/privacy

## Limits without an account

20 images an hour and 60 a day for each person, and 90 MB for each file. All people without an account also share a daily limit. With a free
account, add your **upload-only key** in the settings to use your own limits.

The service is not available in every country. The terms say where it is available.

## Install

**From Obsidian:** open **Settings > Community plugins > Browse**, search for *YourImageShare*, then install it and turn it on.

**By hand:** make the folder `.obsidian/plugins/yourimageshare` in your vault, copy `main.js` and `manifest.json` from the latest release into it,
restart Obsidian, and turn the plugin on.

## Development

`main.js` is plain JavaScript and is the source file. There is no build step.

## Help

Report a problem in the Issues tab, or use https://yourimageshare.com/contact
