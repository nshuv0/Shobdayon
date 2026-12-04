# Architecture

## The big picture

```text
website (search, word pages, contributions, moderation; planned)
   <- backend + database (planned)
      <- validator and data format (built: src/, schema/)
         <- word data (entry files + source registry, data/)
downloads (JSONL, SQLite, CSV; planned) are exported from the same data
```

Shobdayon is a web application for the Bangla language. The word data is its foundation, so the
data format and validator were built first, and every contribution will pass through the same
validator. The data is also published as a free download, and other tools (spell checkers,
keyboards, research) can use it, but the website is the main goal.

## The master copy

- **Now:** the entry files in Git are the master copy. Contributions arrive as pull requests.
- **Planned, not built:** once a backend exists, a SQLite database becomes the master copy. The
  files would be imported into it once. Dataset releases (JSONL, SQLite, CSV) would then be exported
  from the database.

## Storage layout

Each entry is one pretty-printed JSON file under `data/entries/`, in a bucket folder derived from
its ID (see [data-model.md](data-model.md)). A single large JSONL file was considered and rejected:
every edit would be an unreadable one-line diff and public contributions would conflict constantly.
JSONL is planned as a generated release artifact.

`data/entries/` is empty on purpose. Sample entries live only in `tests/fixtures/`.

## Schema

The schema is written once in TypeBox (`src/schema/`) and generated into JSON Schema files in
`schema/`. Those committed files are the language-neutral contract. Data is validated with Ajv
against the generated files, so Shobdayon validates the same way any third party using standard JSON
Schema tooling would. `schema check` fails if the committed files are out of date.

The generated schemas have no `$id` yet. It is deliberately absent until the project's domain is
chosen, because it is a public contract that is costly to change after publication.

## Code layout

| Folder | Purpose |
|---|---|
| `src/schema/` | TypeBox definitions, controlled vocabularies, schema generation |
| `src/text/` | Unicode and Bengali text helpers |
| `src/store/` | ID-to-path mapping, reading entry files, canonical serialisation |
| `src/validation/` | Schema validator, entry and dataset rules, report |
| `src/cli/` | Argument parsing and commands |

The validation core is a library of functions over in-memory objects. The CLI is a thin layer on
top, so a future backend can reuse the same validator for submissions: `checkEntryFile` validates
one submitted file without touching the filesystem and returns its findings and index entry, then
`checkDataset([...existingIndex, submissionIndex])`, with the submission last, reports collisions
such as duplicate IDs on the submission.

## Why TypeScript on Bun

One language for the data tooling, a future static website and a future backend, so types and
validators can be shared. Bun provides the test runner, fast file IO and `bun:sqlite`. The CLI can
be compiled to a single binary with `bun build --compile src/cli/main.ts`. The compiled binary
validates against schemas embedded at build time. `schema build` and `schema check` need the
repository's `schema/` directory, so run them from a checkout.

Dependencies are kept minimal: `typebox`, `ajv` and `ajv-formats` at runtime, plus Biome, TypeScript
and `@types/bun` for development.

## Hosting and CI

The repository is hosted on GitHub and CI is GitHub Actions (`.github/workflows/ci.yml`): a `check`
job runs `bun run check`, and on pull requests a `dco` job checks every commit for a
`Signed-off-by` line.

## Planned, not built

- A public website to search and view words, including sense images. It would be static, with a
  Bun backend added later.
- Registered users who submit words and corrections, moderators who approve, reject or comment, and
  a public API.
- One Bun backend on a single server using SQLite.
- Caddy as the web server.

None of this exists yet. How entries map to SQLite tables, edit history, backups and migrations
will be decided when that milestone starts.
