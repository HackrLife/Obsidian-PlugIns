# Columns

Columns turns a fenced `columns` code block into a side-by-side layout in reading view and live preview. A block holds two or three columns, with an optional ratio such as 2:1. On a narrow pane or a phone the columns stack into one.

## How to use

1. Open the command palette and run "Insert two columns" or "Insert three columns".
2. A `columns` block appears at the cursor, with a `---` line between each column.
3. Write your notes in each column. Markdown, links, lists and embeds all work.
4. To change proportions, add a first line such as `ratio: 2:1`.
5. Switch to reading view, or stay in live preview, to see the columns side by side.

Example:

````
```columns
ratio: 2:1
### Itinerary
- Fri: train, check in
---
### To book
- Cellar tour
```
````

If the plugin is turned off, the block stays as plain readable text.

## Commands

- Insert two columns
- Insert three columns
- Insert two columns (2:1)
- Convert selection to columns: wraps the selected text in a block, using `---` lines or blank-line paragraphs as the column breaks

## Settings

Layout:

- Stack columns below width: 400 to 900 px, default 600
- Gap between columns: small, medium or large
- Show a thin divider line between columns: on by default
- Default ratio for new blocks: for example `2:1`, empty means equal widths

## Notes

- Up to three columns. Extra text is added to the third.
- A ratio needs one number per column, otherwise equal widths are used.
- Nesting one columns block inside another is not supported.
- Colours and fonts come from your theme. No network access is used.

## Install

Search for **Columns** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/columns/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
