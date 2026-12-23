# Page Banners

Shows an image across the top of any note that has a `banner` key in its frontmatter. It works in reading and editing views. Only images stored in your vault are used. Nothing is loaded from the web.

## Use

1. Open a note and run **Choose banner image** from the command palette.
2. Pick an image from the list. The note gets `banner: "[[image.jpg]]"` in its frontmatter.
3. Drag the banner up or down to change which part of the image is visible. The position is saved as `banner_y` when you let go.
4. Run **Remove banner** to delete `banner` and `banner_y`.

You can also write the frontmatter yourself:

```yaml
---
banner: "[[cover.jpg]]"
banner_y: 40
---
```

## Commands

- Choose banner image
- Remove banner
- Reset banner position
- Move banner up
- Move banner down

The commands work in both editing and reading view. The ones that change an existing banner only appear in the command palette when the current note has a banner.

Move up and down shift the picture in 5 percent steps, which is handy on mobile. Move banner up shows a lower part of the image, as if you dragged the picture up. Move banner down shows a higher part. With the banner focused you can also use the up and down arrow keys in the same way.

In editing view the changes are made through the editor, so undo reverts each one in a single step. In reading view the note file is updated directly.

## Settings

- **Banner height**: 80 to 400 px. Default 200.
- **Default position**: 0 to 100 percent, used when a note has no `banner_y`. Default 50.
- **Show in editing view**: on by default.
- **Show in reading view**: on by default.
- **Rounded corners**: on by default.

## Notes

- If the image is missing or renamed, a muted strip says "Banner image not found".
- If the value is a web address, no banner is shown and a notice says only images inside your vault can be used. The notice appears again after you open a different note and come back.
- Notes without a `banner` key are not changed.
- Line endings in your notes are kept as they are.
- Supported types: png, jpg, jpeg, gif, webp, svg, bmp, avif.

## Install

Search for **Page Banners** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/page-banners/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
