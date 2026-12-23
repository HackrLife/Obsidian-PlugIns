# Word Count and Reading Time

Shows the word count and estimated reading time of the open note in the status bar. When you select text, the status bar shows the count for the selection instead.

## Use

1. Open a note. The status bar shows something like `1,248 words · 6 min`.
2. Select text. The status bar changes to `212 of 1,248 words`.
3. Click the status bar item, or run **Show word count details**, to open a popover with words, characters (with and without spaces) and reading time.
4. Press Escape or click elsewhere to close the popover.

The status bar item is hidden when no note is open or when the open file is not a text note. An empty note shows `0 words`. Notes shorter than one minute show `< 1 min`.

Chinese, Japanese and Korean text is counted one character per word.

## Commands

- **Show word count details**: opens the popover.
- **Toggle reading time in status bar**: turns the reading time on or off.
- **Copy word count of current note**: copies the word count to the clipboard.

## Settings

Display
- Show reading time in status bar (on by default)
- Show character count in status bar (off by default)

Counting
- Reading speed in words per minute (230 by default). A value of 0 or a blank field falls back to 230.
- Count words in code blocks (off by default)
- Count words in front matter (off by default)
- Count words in comments, written as `%% %%` (off by default)

## Notes

- Counts update shortly after you stop typing, so large notes stay responsive.
- The plugin never changes your notes or properties and makes no network requests.
- Works on desktop and mobile.

## License

MIT

## Install

Search for **Word Count and Reading Time** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/word-count-reading-time/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```
