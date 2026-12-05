# Architecture

## The big picture

```text
website (search, word pages; contributions and moderation planned)   web/
   <- SQLite database, the master copy of the words                  data/shobdayon.db, src/db/
      <- importers and the validator                                 src/import/, src/validation/
         <- data format and source registry                          src/schema/, schema/, data/sources/
downloads (JSONL + sources.json) are exported from the database       shobdayon export
```

Shobdayon is a web application for the Bangla language. The word data is its foundation, and every
change to it passes through the same validator. The data is also published as a free download, and
other tools (spell checkers, keyboards, research) can use it, but the website is the main goal.

## The master copy

The SQLite database is the master copy of the words. It lives on the server and is not in git: it
is far larger than GitHub allows for one file, and future edits will come through the website rather
than pull requests. The public gets the data as a download generated from the database
(`shobdayon export`), and a developer can rebuild a local database from that download
(`shobdayon load`) or by running the importers.

The source registry, `data/sources/sources.json`, stays in git: licence decisions deserve review in
a pull request. Every command that writes copies it into the database first (upsert only; a source
is never deleted while citations may point to it).

## Database

`bun:sqlite`, built into Bun, so there is no extra dependency. WAL mode lets the website read while
an import writes; foreign keys are on.

- **Tables** mirror the data model one to one (see [data-model.md](data-model.md)): `entries`,
  `senses`, `sense_glosses`, `sense_labels`, `examples`, `relations`, `images`, `forms`,
  `form_features`, `pronunciations`, `etymologies`, `citations` and `sources`. Arrays become child
  tables with a `position` column, so order is kept. Every child row cascades from its entry.
- **Citations** are one table; `owner` is the ID of the entry or item cited. Relations and audio have
  no ID in the model, so they use `<sense id>#r<position>` and `<pronunciation id>#audio`.
- **Search:** `entries.search_key` (indexed) for Bangla prefix search; an FTS5 index over English
  glosses and definitions (`search_terms` feeding `search_en` through triggers).
- **Import memory:** `import_records` and `import_items` remember which entry and item each source
  record became, with a content hash, so re-imports reuse IDs and never overwrite human edits.
- **Migrations:** `src/db/migrations.ts` is a list of SQL scripts; `PRAGMA user_version` counts the
  ones applied, and writers apply the rest when they open the database. A shipped migration is never
  edited; a change is a new entry. The website opens the database read-only and refuses a version it
  does not know.

`src/db/entries.ts` converts between the `LexicalEntry` shape (used by validation, export and the
website) and the tables: `writeEntry` replaces an entry's rows, `readEntry` and `readAllEntries`
assemble entries back. Reading everything takes one query per table, so the full dataset loads in
seconds.

## Website

`web/` is an Astro site rendered by a Bun server on every request (`@astrojs/node` in standalone
mode, run with Bun because of `bun:sqlite`). `src/lib/db.ts` holds the queries.

- Word pages `/word/<id>/`, browse pages `/browse/<letter>/`, about and download pages, and a 404.
- Search: `/api/search.json?q=` returns up to 20 matches, Bangla lemmas by prefix or English glosses
  when the query has Latin letters.
- Interface text is rendered in Bangla and English; a switch (remembered in the browser) shows one.
- Unreviewed entries carry a badge; every page names its sources and their licences.
- Downloads `/download/shobdayon-entries.jsonl` and `/download/sources.json` stream the files the
  last `shobdayon export` wrote to `data/exports/`.

## Imports

```text
sources/<id>/ (gitignored raw download, Bengali only)  <- shobdayon fetch <id>
   -> adapter (src/import/sources/<id>.ts): records -> Contributions (lemma + keyed items)
      -> apply (src/import/apply.ts): one entry per NFC lemma, IDs from the import tables,
         untouched drafts refreshed, human edits and reviewed entries left alone
         -> validate every changed entry -> write entries and import memory in one transaction
```

An import is all or nothing: if any changed entry fails validation, nothing is written.

## Schema

The schema is written once in TypeBox (`src/schema/`) and generated into JSON Schema files in
`schema/`. Those committed files are the language-neutral contract for one entry, as it appears in
the download. Entries read from the database are validated with Ajv against the generated files, so
Shobdayon validates the same way any third party using standard JSON Schema tooling would.
`schema check` fails if the committed files are out of date.

The generated schemas have no `$id` yet. It is deliberately absent until the project's domain is
chosen, because it is a public contract that is costly to change after publication.

## Code layout

| Folder | Purpose |
|---|---|
| `src/schema/` | TypeBox definitions, controlled vocabularies, schema generation |
| `src/text/` | Unicode and Bengali text helpers |
| `src/db/` | Database: migrations, entries, sources, import memory |
| `src/store/` | JSON decoding, canonical serialisation, export file names |
| `src/validation/` | Schema validator, entry and dataset rules, report |
| `src/import/` | Fetching sources, adapters, applying contributions |
| `src/cli/` | Argument parsing and commands |
| `web/` | The website |

The validation core is a library of functions over in-memory objects. The CLI is a thin layer on
top, so the coming backend can reuse the same validator for submissions: `checkEntryValue`
validates one submitted entry without touching the filesystem and returns its findings and index
entry, then `checkDataset([...existingIndex, submissionIndex])`, with the submission last, reports
collisions such as duplicate IDs on the submission.

## Why TypeScript on Bun

One language for the data tooling, the website and the backend, so types and validators are shared.
Bun provides the test runner, fast file IO and `bun:sqlite`. The CLI can be compiled to a single
binary with `bun build --compile src/cli/main.ts`. The compiled binary validates against schemas
embedded at build time. `schema build` and `schema check` need the repository's `schema/`
directory, so run them from a checkout.

Dependencies are kept minimal: `typebox`, `ajv` and `ajv-formats` at runtime, plus Biome, TypeScript
and `@types/bun` for development. The website adds Astro, `@astrojs/node` and two font packages.

## Hosting and CI

The repository is hosted on GitHub and CI is GitHub Actions (`.github/workflows/ci.yml`): a `check`
job runs `bun run check`, a `web` job builds the website, and on pull requests a `dco` job checks
every commit for a `Signed-off-by` line.

## Planned, not built

- Registered users who submit words and corrections, moderators who approve, reject or comment, and
  a public API, in the same Bun server and database.
- Edit history and backups of the database.

## Deployment

`compose.yaml` runs two containers: Caddy (ports 80 and 443, automatic HTTPS for
`$SHOBDAYON_DOMAIN`) and the Bun server built from the `Dockerfile`. The image holds only code;
the host's `./data` (database, exports, registry, media) and `./sources` (raw downloads) are mounted,
so data survives rebuilds and the `shobdayon` command can run in the same image with
`docker compose run --rm web bun run shobdayon <command>`.
