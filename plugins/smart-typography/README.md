# Smart Typography

Tidies punctuation as you type in Obsidian.

- Straight quotes become curly quotes.
- A double hyphen becomes an en dash.
- Three dots become an ellipsis.

Nothing is changed inside inline code, fenced code blocks or frontmatter.

## How to use

1. Enable the plugin. All rules are on by default.
2. Type as usual. Punctuation is replaced as you go.
3. To undo a change, press Backspace straight after it. The characters you typed are put back. Typing anything else makes the change permanent.
4. To fix text that already exists, select it and run **Convert selection** from the command palette.

Text that is pasted in is not changed as you type.

## Commands

- **Convert selection**: applies the switched-on rules to the selected text. Shows "Select some text first." when nothing is selected and "Nothing to convert." when no change is needed.
- **Toggle as-you-type conversion**: turns as-you-type conversion on or off.

## Settings

- **Convert as you type**: on by default.
- **Curly double quotes**: on by default.
- **Curly single quotes and apostrophes**: on by default.
- **Double hyphen to en dash**: on by default.
- **Three dots to ellipsis**: on by default.

Each rule applies both as you type and in Convert selection. If every rule is off, the settings tab says so.

## Notes and limits

- A quote typed at the start of a word is treated as an opening quote, so a leading apostrophe such as in 'tis or '90s gets an opening glyph. Press Backspace straight after it to put the straight quote back.
- Frontmatter is recognised when the note starts with a `---` line followed by a key such as `title: x`, and ends at the next `---` or `...` line. A note that begins with a horizontal rule is not treated as frontmatter.
- Runs of three or more hyphens and four or more dots are left alone.

## Mobile

Works with the on-screen keyboard. Backspace undo works the same way, and Convert selection is available in the command palette.

## Not included

Em dashes, arrows, fractions, language-specific quote styles, and converting a whole note or vault in one go.

## Network use

None. The plugin makes no network requests.

## Install

Search for **Smart Typography** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/smart-typography/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
