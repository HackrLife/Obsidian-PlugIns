# Format Bar

A slim formatting toolbar above the editor with buttons for common Markdown formatting.

## Use

1. Open a note in editing view. The toolbar sits between the tabs and the text.
2. Select text and tap a button, such as Bold, to wrap it. Tap again to remove the formatting. Underscore forms such as `_word_` and `__word__` are recognised and removed too.
3. With nothing selected, a button inserts its syntax and puts the cursor inside it.
4. The Heading button opens a menu of levels 1 to 6, plus Remove heading. The list, task and quote buttons switch the current lines, and the selection stays on those lines afterwards.
5. When several lines are selected, bold, italic, strikethrough, highlight and code apply to each line separately. List, task, quote and heading markers at the start of a line stay outside the formatting, so a list item stays a list item.
6. Code wraps each selected line in backticks. If the selection is a fenced code block, pressing Code again removes the fence.
7. Insert table adds a small table at the cursor, on its own lines.
8. Clear formatting removes inline markers and line prefixes from the selection. With nothing selected it clears the line the cursor is on, including a list, quote or heading prefix.

The toolbar works from the keyboard: Tab moves between buttons and Enter or Space applies the one in focus. Focus returns to the text after the action.

By default the toolbar is hidden in reading view, since there is nothing to format. On narrow desktop windows, buttons that do not fit move into a More menu. On phones the toolbar scrolls sideways and stays pinned to the top of the note pane.

## Settings

- **Show toolbar**: turn the toolbar on or off.
- **Compact buttons**: less padding between buttons.
- **Hide in reading view**: on by default. When turned off, the toolbar stays visible in reading view with its buttons greyed out and disabled, and a tooltip explains that editing view is needed.
- **Buttons**: drag the handle to reorder on desktop, or use the up and down arrows (also on mobile). Use the switch on each row to hide a button.
- **Reset buttons to default**: restores the original order and visibility.

If every button is turned off, the toolbar shows a short message pointing to settings.

## Commands

Every button is also a command, so it can have a hotkey and works from the command palette. Editing commands are only offered in editing view.

- Toggle bold
- Toggle italic
- Toggle strikethrough
- Toggle highlight
- Set heading level 1 to 6
- Toggle bulleted list
- Toggle numbered list
- Toggle task
- Toggle quote
- Toggle code
- Insert link
- Insert table
- Clear formatting
- Show or hide toolbar

## Notes

The plugin makes no network requests and only edits the note you are working in. Each action is a single undo step.

## Install

Search for **Format Bar** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/format-bar/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
