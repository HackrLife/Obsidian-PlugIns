# Zotero Relay: v1 spec

Approved 29 Nov 2026. Status: not yet built.

Plugin id `zotero-relay`, name "Zotero Relay" (both free in the directory). Folder `plugins/zotero-relay`, release repo `HackrLife/zotero-relay`. MIT, written from scratch from public Zotero API docs, the public Nunjucks syntax and Zotero Integration's documented user-facing template and settings schema (Zotero Integration is GPL-3, so none of its code is copied, translated or ported).

**Positioning:** Import Zotero literature notes on desktop and mobile, with tested Zotero Integration template compatibility and protected personal sections.

## Build notes (same as the other plugins in this repo)
- Source is a single `src/main.ts`, built with plain `tsc` (no bundler); see `plugins/citation-snowball` for package.json and tsconfig.json.
- minAppVersion: keep it low, but never below the highest `@since` of any API used. Implement `getSettingDefinitions()` (with `getControlValue` / `setControlValue`) for 1.13+ settings search, plus a classic `display()` settings page as the fallback.
- Obsidian review lessons: authorUrl must be reachable or left out; no CSS `all: unset`; no type assertions that don't change the type.
- Release: release repo `HackrLife/zotero-relay` with `templates/release.yml` as `.github/workflows/release.yml`; add the plugin to the README index table.
- Commits as Dev Das <dev@hackrlife.com>, with no assistant attribution of any kind.

## Findings behind the spec
- Zotero's local API at `http://localhost:23119/api/` serves the web API's read endpoints with no auth; it needs "Allow other applications on this computer to communicate with Zotero" ticked in Settings > Advanced. The personal library is `/users/0/`. Parity with the web API is tested, not assumed.
- Zotero 8 made Citation Key a native field (`citationKey`). Zotero does not generate keys; Better BibTeX still fills them in. Libraries carried across versions can hold keys in either place, so resolution never branches on Zotero version.
- Highlights, comments and notes come through the local API; image and ink annotation images do not (`/file` returns 400).
- ZotLit v2 does not run Zotero Integration templates (its guide says translate Nunjucks to Liquid by hand), ignores `%% begin … %%` persist markers, and is desktop only.
- Reported in review, to confirm in testing (designed for, not relied on): local API returns 403 when Zotero is open with local access off; local API has no default page limit; `/keys/` and `/items/<key>/tags` are missing locally; local `include=bib,citation` works.

## Priority order (if time runs short, cut from the bottom)
1. Preservation and safe re-imports (release gate)
2. Search, import, update
3. Template compatibility with diagnostics
4. Migration from Zotero Integration
5. Citation and bibliography commands

## 1. Preservation (release gate)
- Render the whole note in memory first; write only if rendering succeeds. A failed import leaves the existing note untouched.
- Persist blocks: `%% begin <id> %%` … `%% end <id> %%`, matched by id. Missing, duplicated, nested or unclosed markers make the note ambiguous: it is skipped and reported with the line number, never overwritten.
- Import footer: `%% Import Date: <ISO> %%` as the last line (legacy `Export Date` read too). A malformed date counts as ambiguous. The date advances only after a successful write.
- Before any update the previous content is saved to a backup folder (setting, default `.zotero-relay/backups`, last 5 versions per note).
- Updates show a confirmation with per-note counts (sections kept, annotations added) before writing; batch imports end with a summary ("Imported 3 notes · 12 annotations · 2 persist blocks kept") and per-item results.

## 2. Identity
- Frontmatter on every note: `zotero-key`, `zotero-library` (`user` or `group:<id>`), `citekey`, `doi` (normalised, lower-case, no URL prefix), `zotero-uri` (desktop link), `zotero-web` (zotero.org link).
- Finding the note for an item, in order: `zotero-library` + `zotero-key`; a `zotero://select/...` link anywhere in the note (catches notes Zotero Integration made, whose templates usually embed one); exact citekey in frontmatter or filename. Ambiguous or unresolved: the search modal opens prefilled with the note's title. Renamed and moved notes keep updating.
- Filename collisions get a numeric suffix and are reported. During migration, ambiguous matches are listed for review, never guessed.

## 3. Connection
- Modes: Auto (default), Desktop only, Web only. Auto picks one source per operation and keeps it for that whole operation; local metadata and web annotations are never mixed.
- Auto on desktop probes `/users/0/items?limit=1` with a 750 ms timeout: 200 → desktop; 403 → notice telling you to tick the setting in Zotero, then web if a key is set; refused or timed out → web if a key is set, else a notice. On mobile it skips the probe and goes to web.
- Distinct errors: Zotero not running; local access switched off; web key rejected (401); no permission for a group; rate-limited (429, waits per `Retry-After`); offline.
- Web mode reads what was last synced to zotero.org and needs a connection; settings and the import notice say so.
- Every request goes through Obsidian's `requestUrl` with an explicit `limit` (50 for search, 100 for batches; local has no default and an unbounded query lags Zotero). `Backoff` honoured, at most 4 concurrent requests. Personal and group libraries.

## 4. Search and import
- Search modal: debounced 300 ms, stale requests cancelled, shows title, creators, year, citekey and a badge for group libraries. Multi-select and an import-format picker.
- Output paths are templates themselves (`Literature/{{citekey}}.md`), rendered then cleaned of characters illegal on any platform (`: * ? " < > |`, trailing dots and spaces), and restricted to the vault.

## 5. Templates
- In-house Nunjucks-compatible engine with no `eval` or `new Function` (the real Nunjucks compiles templates with `new Function`, which Obsidian's review flags, and the plugins build with plain `tsc`, no bundler). Real Nunjucks (BSD-2) is the test oracle in development: golden fixtures must render identically in both.
- Published compatibility contract:
  - Output: `{{ }}` with property and bracket access, arithmetic, comparison, `and/or/not`, `in`, inline `x if c else y`, filter pipelines, and method calls on strings, arrays and dates. `__proto__`, `constructor` and `prototype` are blocked.
  - Tags: `if/elif/else`, `for` (with `loop.index`, `index0`, `revindex`, `first`, `last`, `length`, and `else`), `set` incl. block set, `raw`, `include` (vault root, then relative to the template, with cycle detection), `persist`, comments, whitespace control (`{%- -%}`, `{{- -}}`).
  - Filters: Zotero Integration's `filterby` (contains, startswith, endswith, dateafter, dateonorafter, datebefore, dateonorbefore), `format` (moment) and `setAttribute`; Nunjucks built-ins `groupby, sort, selectattr, rejectattr, map, list, join, replace, trim, lower, upper, title, capitalize, default, length, first, last, safe, escape, striptags, nl2br, dump, int, float, round, abs, batch, slice, reverse, truncate, wordcount, urlencode`.
  - Unsupported (`macro`, `extends`, `block`, `call`, `import`, unknown filters): stop with the template path, the construct and the line.
- Template Doctor: during migration and on demand, scans templates and reports each as compatible or lists the lines to fix, with a workaround.

## 6. Data adapter (documented in the README)
- Same variable names as Zotero Integration, with documented types and null defaults: title, citekey, creators (with creatorType), authors (string), date, year, abstractNote, tags, hashTags, collections, notes (HTML), markdownNotes (child notes converted to clean Markdown), attachments (PDF selection: first PDF attachment), annotations, bibliography, desktopURI, webURI, pdfZoteroLink, importDate, lastImportDate, lastExportDate (alias), isFirstImport, plus every native Zotero field (DOI, url, itemType, publicationTitle, volume, issue, pages, extra…).
- Annotations: key, type, annotatedText, comment, color, colorCategory, page, pageLabel, date (moment, local time), tags, hashTags, desktopURI, webURI, attachment (itemKey, title, path); ordered by page then position. colorCategory uses Zotero Integration's colour names (Red, Orange, Yellow, Green, Cyan, Blue, Purple, Magenta, Gray, Black, White) from hue, so existing `colorCategory == "Yellow"` templates keep working. Optional text cleanup (off by default): rejoins words hyphenated across line breaks and replaces ligatures.
- Edited annotations re-render inside template-managed text; annotations deleted in Zotero drop out of it, while text inside persist blocks stays as the user left it.
- Image and ink annotations: a link that opens the annotation in Zotero (desktopURI), plus webURI for mobile.
- Citekey, version-agnostic: `citationKey` if non-empty, else the first `Citation Key:` line in Extra, else the Zotero item key (labelled an identifier, not a bibliography citekey).

## 7. Migration
- Desktop: reads Zotero Integration's `data.json` (`.obsidian/plugins/obsidian-zotero-desktop-connector/data.json`) from the vault config folder. Mobile or elsewhere: pick a copy of that file inside the vault.
- Dry-run report first: import formats (name, output path, template path, CSL style), cite formats, note folder, Template Doctor results per template, and ignored settings (image extraction, DPI, OCR, Tesseract paths, Better BibTeX options). Then Merge (alongside existing formats) or Replace. Zotero Integration's files are never edited.

## 8. Citations and bibliography
- CSL style by Zotero style ID (e.g. `apa`), locale setting (default `en-US`), Zotero's HTML output converted to Markdown, sorting and disambiguation by Zotero; bibliographies requested in chunks of at most 150 items.
- Order when formatting: desktop; else web if "Format with zotero.org" is on (off by default, since it sends item requests to zotero.org); else a plain author–year line labelled as unformatted.
- Commands: insert citation (`[@key]`, formatted citation, or a link to the note, optionally creating it); insert bibliography.

## 9. Show template data
Modal with the exact template data for a chosen item: search, copy as JSON, and a live preview of any import format against it.

## Default note
Frontmatter as in §2 plus title, authors, year, itemType, tags. Body uses Literature Matrix's own section names (Method, Data, Findings, Gaps) so the matrix reads them, each inside a `persist` block so your writing survives re-imports, followed by an Annotations section that re-renders.

## Not in v1
Inline `[@` autocomplete, image/ink annotation images, live sync, writing back to Zotero (possible later through Zotero 10's local write authorisation), Pandoc export.

## Acceptance criteria
- Golden fixtures (Zotero Integration's docs and basic templates plus 5–10 public user templates covering persist, filterby dateafter, groupby colorCategory, pageLabel, hashTags, markdownNotes, lastExportDate, setAttribute, include and output paths) render identically in Relay and real Nunjucks.
- Re-importing twice creates no duplicate notes or annotations; a failed import leaves the prior note intact; malformed markers abort cleanly; moved and renamed notes still update.
- Citekey matrix: native only, Extra only, both (native wins), neither (item key).
- Auto mode in all four states: local on (200), local off (403), Zotero closed, mobile.
- Formatting checked locally for apa, chicago-author-date and ieee, plus a missing style.
- Capability matrix for personal and group libraries, Zotero 7 and 8+, desktop and mobile, local and web (tested on the desktop, the laptop and a phone).
- Pagination, cancellation, backoff and partial batch failures give clear per-item results.
- API keys masked in diagnostics; README says the key lives in the plugin's data.json and travels with a synced vault, and recommends a read-only key.
