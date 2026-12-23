# Paste as Table

Paste cells copied from a spreadsheet and get a Markdown table.

## How it works

1. Copy a block of cells in your spreadsheet app.
2. Paste into a note as usual.
3. The cells arrive as a Markdown table. The first row is the header, and columns that hold only numbers are right-aligned.
4. A notice appears for a few seconds. Choose "Paste as plain text" in it to replace the table with the original text.

Pastes are left alone when they are a single cell or a single line with no tab (whatever the minimum size setting), when the clipboard carries files or images, when the cursor is inside a code block, inline code or a table, or when "Convert on paste" is off.

Cells that contain a pipe character are escaped, line breaks and tabs inside a cell become spaces, and short rows are padded with empty cells. A double quote at the start of a cell is read as a quoted cell only when it is closed properly; otherwise it is kept as a normal character.

## Commands

- **Paste clipboard as table**: convert the clipboard text on demand. It follows the same rules as a normal paste. If the clipboard has no table it shows "Nothing in the clipboard looks like a table." If the cursor is in a code block, inline code or a table, or several selections are active, it shows "Cannot paste a table here." and inserts nothing.
- **Paste clipboard as plain text**: insert the clipboard text unchanged.
- **Undo last table paste**: replace the last pasted table with the original text. It only works in the note the table was pasted into.

The two paste commands read the clipboard directly. Some mobile systems only allow that after a tap or with clipboard permission. If the clipboard cannot be read, a notice says so. The normal paste (long-press and Paste, or the usual shortcut) always works and converts automatically.

## Settings

- **Convert on paste**: on by default.
- **Treat first row as header**: on by default.
- **Right-align number columns**: on by default.
- **Notice duration**: 2 to 10 seconds, 5 by default.
- **Minimum size to convert**: 2 cells, 2 rows, or 2 rows and 2 columns (default). With "2 cells", one row of two or more tab-separated cells converts, and so does one column of two rows that contains a tab. With "2 rows", at least two rows are needed. With "2 rows and 2 columns", both are needed. A single cell, or a single line with no tab, is always pasted as plain text.

## Notes

Choosing "Paste as plain text" in the notice, or running the undo command, replaces the table with the original text in a single edit. The cursor is placed after the restored text. The edit can itself be undone with the editor's undo to bring the table back. If the table paste replaced a selection, the replaced text is not restored, which matches what a plain paste would have done.

Works on desktop and mobile. The plugin reads only the clipboard content you paste, or the clipboard when you run a command. It makes no network requests.

## Install

Search for **Paste as Table** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/paste-as-table/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
