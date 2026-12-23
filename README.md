# Obsidian PlugIns

Source for every Obsidian plugin I build, one folder per plugin. All of them are free and open source.

## Plugins

| Plugin | What it does | Status | Install |
| --- | --- | --- | --- |
| [Literature Matrix](plugins/literature-matrix) | Compare research notes side by side in a synthesis matrix, with papers as rows and sections such as Method, Data, Findings and Gaps as columns. | 1.0.3, live | [Obsidian directory](https://community.obsidian.md/plugins/literature-matrix) |
| [Research Experiment Record](plugins/research-experiment-record) | Turn a research note into a linked experiment record with a hypothesis, method, metrics, evidence, and results. | 1.0.1, preparing submission | [HackrLife/research-experiment-record](https://github.com/HackrLife/research-experiment-record) |
| [Citation Snowball](plugins/citation-snowball) | Import papers by DOI, arXiv or PubMed ID, then follow their references and citations to pick the next papers and turn them into literature notes. | 1.0.3, live | [Obsidian directory](https://community.obsidian.md/plugins/citation-snowball) |
| [Zotero Relay](plugins/zotero-relay) | Import Zotero literature notes on desktop and mobile, with tested Zotero Integration template compatibility and protected personal sections. | 1.0.1, preparing submission | [HackrLife/zotero-relay](https://github.com/HackrLife/zotero-relay) |
| [Columns](plugins/columns) | Lay out a block of notes in two or three columns that collapse on narrow screens. | 1.0.0, preparing submission | [HackrLife/columns](https://github.com/HackrLife/columns) |
| [File Colours](plugins/file-colours) | Give files and folders a colour dot in the file explorer and tabs. | 1.0.0, preparing submission | [HackrLife/file-colours](https://github.com/HackrLife/file-colours) |
| [Format Bar](plugins/format-bar) | Add a clean formatting toolbar above the editor, with buttons you can reorder. | 1.0.0, preparing submission | [HackrLife/format-bar](https://github.com/HackrLife/format-bar) |
| [Highlighter](plugins/highlighter) | Highlight in six colours with one key, label each colour, and list or copy every highlight in a note. | 1.0.0, preparing submission | [HackrLife/highlighter](https://github.com/HackrLife/highlighter) |
| [Image Tidy](plugins/image-tidy) | Resize, align, caption and zoom images from a small toolbar in the editor. | 1.0.0, preparing submission | [HackrLife/image-tidy](https://github.com/HackrLife/image-tidy) |
| [Page Banners](plugins/page-banners) | Show a banner image at the top of a note from a frontmatter key. | 1.0.0, preparing submission | [HackrLife/page-banners](https://github.com/HackrLife/page-banners) |
| [Paste as Table](plugins/paste-as-table) | Paste cells from a spreadsheet as a Markdown table. | 1.0.0, preparing submission | [HackrLife/paste-as-table](https://github.com/HackrLife/paste-as-table) |
| [Smart Typography](plugins/smart-typography) | Type curly quotes, dashes and ellipses as you write, with a toggle per rule. | 1.0.0, preparing submission | [HackrLife/smart-typography](https://github.com/HackrLife/smart-typography) |
| [Table of Contents](plugins/table-of-contents) | Insert a table of contents block that updates as you write. | 1.0.0, preparing submission | [HackrLife/table-of-contents](https://github.com/HackrLife/table-of-contents) |
| [Word Count and Reading Time](plugins/word-count-reading-time) | Show words, characters and reading time for the open note in the status bar. | 1.0.0, preparing submission | [HackrLife/word-count-reading-time](https://github.com/HackrLife/word-count-reading-time) |

## How this repo is organised

```
plugins/
  <plugin-id>/          one folder per plugin, named by its manifest id
    src/main.*          source
    styles.css
    manifest.json       id, name, version, minAppVersion
    versions.json       plugin version → minimum app version
    package.json
    README.md           shown on the plugin's own repo and in the directory
    LICENSE
    docs/               screenshots
.github/workflows/
  publish.yml           publishes one plugin to its release repo
```

Obsidian installs a plugin from a repo that has `manifest.json` at its root and the build files attached to a GitHub release. So each plugin also has a small release repo of its own, `HackrLife/<plugin-id>`. Nothing is edited there by hand: the publish workflow copies the plugin's folder across, and the release repo's own Release workflow builds the plugin and creates the release whenever the version in `manifest.json` is new.

## Releasing a plugin

1. Raise `version` in the plugin's `manifest.json` and `package.json`, and add the new version to `versions.json`.
2. Commit, then push a tag named `<plugin-id>@<version>`:

```bash
git tag literature-matrix@1.0.1
git push origin literature-matrix@1.0.1
```

The workflow checks the tag against `manifest.json` and syncs the folder to `HackrLife/<plugin-id>`. The release repo then builds the plugin and creates the release with `main.js`, `manifest.json` and `styles.css`. Obsidian reviews each new release automatically.

The publish workflow needs one repository secret, `PUBLISH_TOKEN`: a fine-grained GitHub token with Contents read and write on the release repos.

## Adding a plugin

1. Create the empty release repo `HackrLife/<plugin-id>` (public, no README) and add it to `PUBLISH_TOKEN`. Copy `templates/release.yml` into it as `.github/workflows/release.yml`.
2. Add `plugins/<plugin-id>/` with the files above and a row in the table.
3. Release `1.0.0` as above, then submit the release repo once at [community.obsidian.md](https://community.obsidian.md).

## Rules

- The plugin id is the folder name and the release repo name, and never changes after release.
- Names and descriptions never contain "Obsidian" or "plugin".
- Plugins work offline unless the feature needs the network, and never send notes anywhere without saying so in the README.

## About this work

Built by Dev Das as a personal project, on my own time and equipment. It is not connected to or endorsed by any employer. It runs on your own files and data; nothing is collected.

## License

MIT © Dev Das. Each plugin carries its own `LICENSE`.
