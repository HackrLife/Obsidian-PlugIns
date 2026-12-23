# Image Tidy

Image Tidy adds a small toolbar to images in your notes. Resize, align, add a caption or zoom, without editing link syntax by hand. It works only on images stored in your vault.

## How to use

1. Open a note with a local image.
2. Hover the image (or tap it on mobile). A toolbar appears above it.
3. Pick a size preset, or choose Left, Centre or Right.
4. Choose Caption, type your text and press Enter to save. Saving an empty caption removes it.
5. Choose Zoom to open the viewer. Press Escape or click outside to close it. The viewer supports the mouse wheel, dragging and pinch to zoom.

With the toolbar set to On click only, click an image to show the toolbar and click it again to hide it.

Size, alignment and caption are stored in the image link itself, for example `![[photo.png|center|400|cap:South bed]]`, so they persist when you reopen the note. The plugin reads these values from each image and applies alignment, and shows the caption under the image in reading view and under embedded images in the editor.

## Where the settings are stored

Alignment and caption are written as extra parts of the link text (`center`, `cap:...`). Obsidian itself only uses the width. Other tools and renderers will treat the extra parts as plain alt text, and a markdown image such as `![alt|center|200](a.png)` may show that text literally outside Obsidian. Use Reset (toolbar or command) to remove all of them.

Inside a table row the separators are written as `\|`, and Image Tidy reads and writes them that way, also inside a callout.

A word that leads the alt text of a markdown image, such as `![right|300](a.png)`, is kept as alt text and is not read as an alignment. In wiki embeds the first part after the file name is read as an alignment when it is left, right, center or centre.

Images with no size, alignment or caption in their link are never restyled. The default alignment setting applies only to images that already have a size or caption but no alignment of their own.

## How the right image is found

The toolbar only appears when the plugin can tell exactly which text in the note an image comes from. In the editor it asks the editor for the line of the image. In reading view it uses the source lines of the rendered section. If a line holds several images, the one whose file matches the image you point at is used. When the same file appears more than once, the order on screen is matched to the order in the note. If there is no single clear match, no toolbar is shown, and nothing is ever guessed. Before changing a note, the plugin checks that the text at that position is still the image it read, and does nothing if it changed.

Images inside fenced code blocks are ignored. Images inside an embedded note get no toolbar, because their text lives in another file. Remote images (http or https) never show the toolbar. HTML image tags and block embeds are not supported.

## Missing image files

If the image file is missing, the toolbar shows a short message and a Reset button only. The message appears in the toolbar itself, and a notice is shown when you press Reset. The other commands show a notice that points you to Reset image at cursor to original, which removes the size, alignment and caption from the link.

## Commands

- Zoom image at cursor
- Resize image at cursor to next preset
- Align image at cursor left
- Align image at cursor centre
- Align image at cursor right
- Edit caption of image at cursor
- Reset image at cursor to original

Every action is available from the command palette, which is the way to use it on mobile if you prefer. Reset removes the size, alignment and caption from the link.

In editing mode the commands act on the image at the cursor. In reading view there is no cursor, so a command acts on the image your pointer is over, or that you tapped in the last few seconds. If the note has a single image, that image is used. If the note has several images and none is chosen, a notice asks you to point at one image first. If every image is remote, the notice says Image Tidy works with images in your vault only.

## Settings

- **Size presets**: widths in pixels, separated by commas. Default 200, 400, 600, 800. Entries must be whole numbers from 20 to 4000. Invalid entries are ignored and listed under the field. If no entry is valid, or the field is empty, the previous list stays in use and a short hint is shown.
- **Default alignment**: Left, Centre or Right. Applied to resized or captioned images that have no alignment of their own.
- **Show toolbar**: On hover, or On click only.
- **Zoom with mouse wheel in viewer**: on or off.
- **Show caption under image**: on or off.
- **Reset all to defaults**: restores every setting.

## Notes

- The plugin never changes image files, only the text of the note you are editing.
- Captions are not drawn inside table cells or callouts. The caption text is still stored in the link.
- In the editor, a caption line is shown only for images written as wiki embeds. A plain markdown image keeps its caption in the link and shows it in reading view.
- Up to 400 images are styled at a time, which keeps very large notes responsive.
- No network access and no data collection.

## License

MIT

## Install

Search for **Image Tidy** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/image-tidy/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```
