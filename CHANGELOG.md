# Changelog

## 0.5.3

Previews that stopped following their file:

- A file edited outside VS Code while VS Code also held it open — as a chat session does
  with the files an agent edits — could stay old in the preview until it was reopened.
  The preview now reads the file from disk unless it has unsaved changes in an editor.
- A file reached through a symbolic link (a linked folder, or a link to the file) is
  followed: VS Code's watchers do not follow links, so its real place is watched too.
- A preview on screen checks its file every two seconds as well, for the places where
  change events never come: network drives, `/mnt/c` in WSL, or past the system's limit
  on watched files.

## 0.5.2

- In VS Code for the Web (a tunnel, vscode.dev, `code serve-web`), clicking a link in a
  preview no longer also opens a browser tab saying "The requested content does not
  exist". The same happened with <kbd>Ctrl</kbd>+click.

## 0.5.1

- Clicking a file whose preview is already open no longer opens a second preview after a
  window reload or an extension update. VS Code hands a preview tab back only once it is
  shown, so a preview hidden behind another tab went unnoticed; it is now found and
  shown, and a tab left dead by an extension restart is replaced in place.

## 0.5.0

Catching up with VS Code's built-in Markdown preview:

- **Updates in place.** When a file changes, only what differs is redrawn: images and
  diagrams no longer flicker, folds and the selection stay, and the passage being read
  stays where it is even when text is added above it.
- Files outside the workspace, or excluded by `files.watcherExclude`, are followed too. A
  file that is written to continuously is drawn as it grows instead of when it stops.
  Images are reloaded when their files change.
- **Scroll sync** between a preview and an editor side by side, in both directions, and
  optionally a mark at the cursor's block. Follows `markdown.preview.scrollPreviewWithEditor`,
  `scrollEditorWithPreview` and `markEditorSelection`.
- VS Code's settings are honoured: `markdown.styles`, `markdown.preview.fontFamily`,
  `fontSize`, `lineHeight`, `breaks` and `typographer`, `markdown.math.macros`,
  `editor.wordWrap` in code blocks, and `files.encoding` (VS Code 1.100 or later).
- Markdown plugins and preview styles contributed by other extensions are used; turn this
  off with `knowledgeWalk.markdownExtensions`.
- Raw HTML: relative `<img>`, `<video>`, `<audio>`, `srcset` and `<a href>` work.
- Links to a line (`main.ts#L10`), to a folder, and to a page without its `.md`.
- <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> switches between editor and preview, and
  <kbd>Ctrl</kbd>+<kbd>K</kbd> <kbd>V</kbd> opens the preview to the side.
- *Copy Image* and *Open Image* in the context menu.
- All highlight.js languages, and fences written as `ts {1,3}`, `ts:file.ts` or `{.ts}`.
- Heading ids drop full-width punctuation, so links to such headings agree with VS Code
  and GitHub.

Also fixed: diagrams containing `-->` were not redrawn after a colour theme change, and
with `retainHiddenPreviews` off a tab came back at the top instead of where it was left.

## 0.4.1

- The OKF bundle root is found even when no `index.md` declares `okf_version` (as in the
  bundles the OKF repository ships): it is the top of the run of directories that each
  hold an `index.md`. References such as `policies/margin-standard.md` in those bundles
  now resolve.
- The middle trust tier is labelled *machine-confirmed*, the term OKF §5.3 uses (was
  *machine-checked*).

## 0.4.0

- **Renamed from mdExplorer to KnowledgeWalk.** Settings and commands move from
  `mdExplorer.*` to `knowledgeWalk.*`, and the per-wiki file from `.mdexplorer.yaml` to
  `.knowledgewalk.yaml`.
- **Configurable wiki root key.** `knowledgeWalk.wikiRootKey` names the front matter key
  that declares a document's wiki root (default `root`); the metadata card hides that key.
- **Configurable file extensions.** `knowledgeWalk.knownFileExtensions` adds extensions whose
  broken references in front matter are flagged. The built-in list is now domain-neutral.
- **Localisation.** The preview's own text (card labels, banners, hover text, errors) is
  localisable, with a Japanese translation.
- Documentation, samples and examples rewritten in English around a neutral example wiki;
  example `.knowledgewalk.yaml` files for a minimal OKF wiki, Obsidian-style notes, ADRs and
  a research wiki under `docs/examples/`.

## 0.3.2

- Links inside metadata-card chips stay readable in themes whose badge colour equals the
  link colour (Light 2026).
- Folds (*Details*) stay open per document, and Back opens the fold around the link it
  returns to.

## 0.3.1

- JSON schema for `knowledgeWalk.frontMatterDisplay`: completion and validation in
  `settings.json`, and for `.knowledgewalk.yaml` through the YAML extension.

## 0.3.0

- **OKF v0.2 support.** Front matter is drawn as a metadata card: lifecycle banners,
  badges with the verification tier, the description, sources, and the remaining keys
  under *Details*.
- References in front matter (Concept IDs, relative and root-relative paths) become
  links labelled with the target's title; ambiguous and missing references are marked.
- `[^id]` citations of `sources[].id` become numbered links to the source list.
- Hovering a link to a Markdown page shows its title and description.
- Card layout is configurable through `knowledgeWalk.frontMatterDisplay` and a per-wiki
  `.knowledgewalk.yaml`.
- Dates are shown as written, without time-zone conversion.

## 0.2.x

- Switching between preview and editor keeps the reading position.

## 0.1.0

- Initial release: Markdown opens as a preview, links navigate within the tab, and each
  tab has Back/Forward history. Wiki links, Mermaid, KaTeX, front matter handling.
