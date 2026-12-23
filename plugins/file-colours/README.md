# File Colours

Give any file or folder one of eight colours. A small dot appears next to the name in the file explorer and on the tab, so important notes and projects are easy to spot.

Colours are stored in the plugin's own data file. Your notes and their properties are never changed.

## How to use

1. Right-click a file or folder in the file explorer. On mobile, long-press it.
2. Choose **Set colour** and pick a colour.
3. To remove it, choose **Clear colour** in the same menu.

On a build of Obsidian without submenus, **Set colour** opens a list of the colours instead.

Renaming or moving a coloured file or folder in Obsidian keeps its colour. Deleting a file removes its entry. If a file disappears outside Obsidian, its entry is kept until you clear all colours, so a restored file keeps its dot.

## Commands

- Set colour for current file
- Clear colour for current file
- Clear all colours (asks for confirmation and shows how many files are affected)
- Show colour dots on tabs (toggle)

## Settings

- **Show dots in file explorer**: on by default.
- **Show dots on tabs**: on by default.
- **Folder colour applies to files inside**: off by default. When on, files without their own colour show the dot of the nearest coloured folder.
- **Colour names**: rename any of the eight colours. Names appear in menus and tooltips.
- **Clear all colours**: removes every colour after confirmation.

## Notes

- Only the eight built-in colours are available.
- The plugin does not use the network.

## Install

Search for **File Colours** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/file-colours/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
