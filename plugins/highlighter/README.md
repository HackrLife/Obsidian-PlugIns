# Highlighter

Wrap selected text in one of six colours, then browse every highlight in the open note from a side panel.

Highlights are stored in Obsidian's built-in format with the colour emoji straight after the opening marks, for example `==🟢text==`. The colours stay in your notes even if you remove the plugin.

## Use

1. Select some text.
2. Right-click and choose "Highlight…", or run "Highlight selection: choose colour".
3. In the colour menu press 1 to 6 to apply a colour, or use the arrow keys and Enter. Press 0 to remove the highlight and Esc to close. With a mouse, click a dot. On touch, tap a dot to focus it and tap again to apply.

While the menu is open, the status bar shows how many words are selected, and typing does not change the note.

Applying a colour to text that is already highlighted replaces the old colour. A selection that spans several paragraphs gets one highlight per paragraph, and list or quote markers stay outside the highlight. Text inside code cannot be highlighted.

## Highlights panel

Run "Show highlights panel" to open the panel in the right sidebar. It lists every highlight in the open note in order, with colour filters and counts. Click a row, or press Enter on it, to jump to that highlight. "Copy" copies the listed highlights as Markdown grouped by colour label. A plain `==text==` highlight is listed under "No colour".

## Read-only notes

In reading view, or in a note that is locked or read-only, the highlight commands and the "Highlight…" menu item are unavailable. The panel still lists, filters, jumps and copies.

## Commands

- Highlight selection: choose colour
- Highlight selection: red, orange, yellow, green, blue, purple
- Highlight selection: default colour
- Remove highlight
- Show highlights panel
- Copy highlights as Markdown
- Put highlights in a new note (never overwrites an existing note)
- Convert old highlights in this note (turns `<mark class="hl-…">` tags into the built-in format after asking, changing only those tags)

Every command can be added to the mobile toolbar.

## Settings

- Default colour: used by "Highlight selection: default colour".
- Colour meanings: an optional label of up to 24 characters for each colour. It appears in the colour menu, the panel and copied Markdown.
- Add ribbon button: adds a ribbon button that opens the panel.

## Privacy

The plugin makes no network requests and collects nothing.

## Install

Search for **Highlighter** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/highlighter/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
