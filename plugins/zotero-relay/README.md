# Zotero Relay

Import Zotero literature notes on desktop and mobile. Zotero Relay runs your existing Zotero Integration templates, and your own writing survives every re-import.

## What it does

- **Imports and updates literature notes** from Zotero: metadata, abstract, child notes, highlights, comments and tags, written through a template.
- **Works on desktop and mobile.** On desktop it reads Zotero on your computer through Zotero's local API. On mobile, or when Zotero isn't running, it reads your library from zotero.org with a web API key.
- **Runs Zotero Integration templates.** The template language is a Nunjucks-compatible engine tested against real Nunjucks, with the same variables and filters as Zotero Integration (`filterby`, `format`, `setAttribute`, `persist`, …). The Template Doctor lists any line that needs changing.
- **Protects what you write.** Text inside persist blocks is kept, a note is only rewritten after its new version renders without errors, notes with damaged markers are skipped rather than overwritten, and the previous version of every updated note is backed up.
- **Finds the right note** even after you rename or move it, including notes Zotero Integration made.
- **Inserts citations and bibliographies**: Pandoc `[@key]`, citations and bibliographies formatted by Zotero in any CSL style, or links to your notes.

## Getting started

**Desktop.** In Zotero 7 or later, open **Settings › Advanced** and tick **Allow other applications on this computer to communicate with Zotero**. Keep Zotero open while you import.

**Mobile, or without Zotero open.** Create a read-only key at [zotero.org/settings/keys](https://www.zotero.org/settings/keys) (tick "Allow library access", and give read access to any groups you want) and paste it into **Settings › Zotero Relay › Web API key**. zotero.org has what was last synced from Zotero, so sync first.

Then run **Import from Zotero**, search, tick the items you want, choose an import format and select **Import**.

## Commands

| Command | What it does |
| --- | --- |
| Import from Zotero | Search your library (and group libraries) 50 results at a time with **Load more**, tick items, import them. Also in the ribbon. |
| Update this note from Zotero | Re-imports the item behind the current note. |
| Update all Zotero notes | Re-imports every note that has `zotero-key` and `zotero-library`. |
| Insert citation | Pandoc citation, formatted citation or link to the note, from your cite formats. |
| Insert bibliography | Formats the items cited in the note (`[@key]` citations and links to Zotero notes), or ones you pick. |
| Migrate from Zotero Integration | Dry-run report, then adds the formats and links existing notes. |
| Check templates (Template Doctor) | Checks each import format's template. |
| Show template data | The exact data a template receives for an item, as JSON, with a live preview. |
| Check the Zotero connection | Shows which source would be used, with the API key masked. |

## Safe re-imports

**Persist blocks.** Anything between `%% begin <name> %%` and `%% end <name> %%` is yours. On re-import the text you wrote there is kept exactly, and anything new the template renders inside the block is added after it, the way Zotero Integration's `{% persist "name" %}` works. A block the template no longer has is moved to the end of the note instead of being dropped.

**Notes you wrote yourself.** If a note matched by link or citekey was never imported (no import date and no persist blocks), its whole text is kept in a `previous note text` persist block at the end of the note.

**Nothing is written until the note renders.** Each note is rendered in memory first. If the template fails, the existing note is left untouched and the error names the template, the line and the construct.

**Ambiguous notes are skipped.** A missing, duplicated, nested or unclosed persist marker, or an import date that isn't a valid date, means Zotero Relay can't tell what's yours. The note is skipped and reported with the line number.

**Backups and confirmation.** Before updating, Zotero Relay shows each note with how many sections it keeps and how many annotations it adds. The previous version is saved to `.zotero-relay/backups` (last 5 per note; change the folder in settings). Batch imports end with a summary ("Imported 3 notes · 12 annotations · 2 persist blocks kept") and a result per item.

**Import date.** The last line of each note is `%% Import Date: <date> %%` (Zotero Integration's `Export Date` is read too). It feeds `lastImportDate`, and only moves forward after a successful write. Re-importing a note whose content hasn't changed just moves the date forward, with no backup or confirmation needed.

**Properties.** The template's properties are refreshed on every import. Properties you added yourself (such as `status` or `rating`) are kept.

## How notes are matched to items

Every note gets these properties:

| Property | Example |
| --- | --- |
| `zotero-key` | `ABCD1234` |
| `zotero-library` | `user`, or `group:12345` for a group library |
| `citekey` | `he2016deep` |
| `doi` | `10.1109/cvpr.2016.90` (lower case, no `https://doi.org/`) |
| `zotero-uri` | `zotero://select/library/items/ABCD1234` |
| `zotero-web` | the item's page on zotero.org |
| `zotero-format` | the import format used, so updates use the same template |

To find the note for an item, Zotero Relay looks for, in order: matching `zotero-library` and `zotero-key`; a `zotero://select/...` link anywhere in the note (Zotero Integration templates usually include one); the exact citekey as the `citekey` property or the file name. If more than one note matches, nothing is guessed: the item is skipped and the notes are listed. Renamed and moved notes keep updating. A new note whose file name is taken gets a number (`he2016deep 2.md`) and the result says so.

## Templates

An import format has a name, an output path, a template file and an optional CSL style for the `bibliography` variable. Leave the template empty for the built-in note: properties, abstract, **Method**, **Data**, **Findings** and **Gaps** sections (the [Literature Matrix](https://community.obsidian.md/plugins/literature-matrix) column names), each in a persist block, Zotero notes, and an Annotations section that refreshes on every import.

Output paths are templates too, for example `Literature/{{citekey}}.md` or `Papers/{{creators[0].lastName}} {{year}}.md`. Characters that aren't allowed in file names on some system (`: * ? " < > |`), trailing dots and spaces, and `..` are removed, so notes always land inside the vault.

### Compatibility contract

Zotero Relay interprets templates itself (no `eval` and no `new Function`). Golden fixtures render identically in Zotero Relay and in real Nunjucks; run `npm test` to check.

- **Output:** `{{ }}` with property and bracket access, arithmetic (`+ - * / // % **`), comparison, `and`, `or`, `not`, `in`, `is` tests, `~` concatenation, inline `x if c else y`, filter pipelines, regular expressions as `r/…/g`, and method calls on strings, arrays and dates (`title.toUpperCase()`, `importDate.format("YYYY")`). `__proto__`, `constructor` and `prototype` are blocked.
- **Tags:** `if` / `elif` / `else`, `for` (with `loop.index`, `index0`, `revindex`, `revindex0`, `first`, `last`, `length`, and `else`), `set` (including block `set`), `raw`, `include` (vault root first, then relative to the template, with cycle detection; the path must be quoted), `persist`, comments, whitespace control (`{%- -%}`, `{{- -}}`).
- **Zotero Integration filters:** `filterby(property, operator, value)` with `contains`, `startswith`, `endswith`, `dateafter`, `dateonorafter`, `datebefore`, `dateonorbefore`; `format(momentFormat)`; `setAttribute(name, value)`.
- **Nunjucks filters:** `abs`, `batch`, `capitalize`, `default` (`d`), `dump`, `escape` (`e`), `first`, `float`, `groupby`, `int`, `join`, `last`, `length`, `list`, `lower`, `map` (`map(attribute="tag")` or `map("filter", args…)`), `nl2br`, `rejectattr`, `replace`, `reverse`, `round`, `safe`, `selectattr`, `slice`, `sort`, `string`, `striptags`, `title`, `trim`, `truncate`, `upper`, `urlencode`, `wordcount`.
- **Not supported:** `macro`, `call`, `extends`, `block`, `import`, `from`, filter blocks and unknown filters. Rendering stops with the template path, the construct and the line, and the Template Doctor suggests a workaround.

Templates render with Nunjucks' defaults: no autoescaping, `trimBlocks` and `lstripBlocks` off.

### Template data

The same variable names as Zotero Integration. Missing values are empty strings, empty lists or `null`, never errors.

| Variable | Type | Notes |
| --- | --- | --- |
| `title`, `itemType`, `date`, `abstractNote` | string | `date` as entered in Zotero |
| `year` | string | from Zotero's parsed date |
| `citekey` | string | `citationKey` if set, else the first `Citation Key:` line in Extra, else the Zotero item key (an identifier, not a bibliography citekey) |
| `creators` | list | `firstName`, `lastName` or `name`, and `creatorType` |
| `authors` | string | authors' names, comma-separated |
| `tags` | list | `tag`, `type` |
| `hashTags` | string | `#tag-one #tag-two` |
| `collections` | list of strings | collection names |
| `notes` | list | child notes: `key`, `note` (HTML), `tags`, `dateAdded`, `dateModified` |
| `markdownNotes` | string | child notes converted to Markdown |
| `attachments` | list | `itemKey`, `title`, `filename`, `contentType`, `path` (desktop), `desktopURI` |
| `annotations` | list | see below |
| `bibliography` | string | Markdown, when the import format has a CSL style |
| `desktopURI`, `webURI` | string | open the item in Zotero / on zotero.org |
| `pdfZoteroLink` | string | Markdown link that opens the first PDF in Zotero |
| `importDate` | date | now |
| `lastImportDate`, `lastExportDate` | date | from the note's import date; 1 January 1970 on first import |
| `isFirstImport` | boolean | true when there's no note yet |
| every native Zotero field | string | `DOI`, `url`, `publicationTitle`, `volume`, `issue`, `pages`, `extra`, … |

Each annotation has `key`, `type` (`highlight`, `underline`, `note`, `text`, `image`, `ink`), `annotatedText`, `comment`, `color`, `colorCategory`, `page`, `pageLabel`, `date` (when it was added, local time), `dateModified`, `tags`, `hashTags`, `desktopURI`, `webURI` and `attachment` (`itemKey`, `title`, `path`). They're ordered by attachment, then page, then position. `colorCategory` uses Zotero Integration's names (Red, Orange, Yellow, Green, Cyan, Blue, Purple, Magenta, Gray, Black, White), so `colorCategory == "Yellow"` keeps working. Dates are moment objects: use `| format("YYYY-MM-DD")` or `.format(…)`.

Image and ink annotations aren't extracted as images: link to them with `desktopURI` (opens the annotation in Zotero) or `webURI` on mobile. Turn on **Clean up annotation text** to rejoin words hyphenated across line breaks and replace ligatures.

## Migrating from Zotero Integration

Run **Migrate from Zotero Integration**. On desktop it reads Zotero Integration's settings from the vault's config folder; elsewhere, pick a copy of its `data.json` inside the vault. You get a dry-run report first: import formats (name, output path, template, CSL style), cite formats, Template Doctor results for each template, and the settings that don't carry over (image extraction, DPI, OCR, Tesseract paths, Better BibTeX options). Then choose **Merge** (keep your formats and add these) or **Replace**.

The same window lists existing notes that link to exactly one Zotero item. Linking them adds `zotero-key`, `zotero-library` and `zotero-uri` (and the migrated format) to their properties so updates find them. Notes that link to several items, or items linked from several notes, are listed for you to review and never guessed. Zotero Integration's own files are never edited.

## Citations and bibliography

Formatting uses Zotero's CSL styles by style ID (`apa`, `chicago-author-date`, `ieee`, …) and your locale (default `en-US`); Zotero handles sorting and disambiguation, and its HTML output is converted to Markdown. Bibliographies are requested in chunks of at most 150 items (50 on zotero.org).

Formatting happens in Zotero desktop when it's running. Otherwise, with **Format with zotero.org** on, the items are formatted by zotero.org; with it off (the default), an unformatted author–year line marked `%% unformatted %%` is inserted.

## Network and privacy

- On desktop, Zotero Relay talks to Zotero on your own computer at `localhost:23119`. Nothing leaves your computer.
- With a web API key, it reads your library from `api.zotero.org` when Zotero desktop isn't available (always on mobile), and, if you turn on **Format with zotero.org**, sends item requests there to format citations.
- Notes are never sent anywhere. Zotero Relay only reads from Zotero; it never writes to your library.
- The API key is stored in this plugin's `data.json` in your vault's config folder, so it travels with a synced vault. Use a read-only key. Diagnostics show it masked.

## Not in v1

Inline `[@` autocomplete, extracting image and ink annotations as images, live sync, writing back to Zotero, and Pandoc export.

## Development

`npm install`, then `npm run build` (plain `tsc`, no bundler) or `npm test` to build and run the golden template fixtures against real Nunjucks, plus the preservation, identity, connection and end-to-end import tests. With Zotero open and local access on, `node test/live.js` runs read-only checks against your own library, and `node test/live-e2e.js [path/to/literature-matrix/main.js]` imports, edits, breaks, moves and re-imports notes in a temporary vault through the real plugin.

## License

MIT © Dev Das. Written from scratch from Zotero's public API documentation, the public Nunjucks syntax, and Zotero Integration's documented templates and settings; no Zotero Integration code is used.
