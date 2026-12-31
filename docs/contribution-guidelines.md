# Contribution guidelines

Read [`CONTRIBUTING.md`](../CONTRIBUTING.md) first for DCO sign-off and licences.

## Principles

- **No invented content.** Every definition, example, etymology, citation and licence must be real
  and traceable. If you do not know it, leave it out (`null`, an empty array, or absent).
- **AI-generated text is never verified content.** Text drafted by an AI assistant is not curated
  content and must not enter the dataset, even as a draft.
- **Validation is not linguistic review.** Passing `validate` means an entry is well formed and
  traceable, not that it is correct.
- Do not copy from an external source unless it is registered in `data/sources/sources.json` with a
  verified licence.

## Suggesting a change to the words

The word data lives in a SQLite database, not in this repository, so it cannot be changed through
a pull request. Change it on the website instead:

1. Register and verify your email.
2. Open a word and choose **Edit**. To add a word, use the button on the home page: a short form
   asks for one meaning, where it is said and how you know it, and shows the word before you send it.
3. The editor starts in a simple view that asks only for the words. When you save, it cites your
   new and changed text for you: you confirm that you wrote it yourself (or may share it) under
   CC BY-SA 4.0, or you say which published source it came from. Origins (etymologies) and examples
   marked quoted or adapted always need a published source other than `shobdayon`, chosen on the
   item; never invent them. **Show all fields** (and maintainers' default) lets you cite item by
   item, with page, link and note.
4. Write a short summary and send it. The validator checks the word first and shows errors next to
   the fields.

You can add a picture to a meaning and a recording to a pronunciation in the same form. Upload
only your own work: you confirm that you made it and release it under CC BY-SA 4.0, and your name
is shown as its author. Pictures are JPEG, PNG or WebP (up to 5 MB, 6000 pixels on a side, not
animated); recordings are Ogg Opus (up to 2 MB and 30 seconds). Location and camera details are
removed from photos. A file is visible to others only once a maintainer has approved the word.

A contributor's change waits for a maintainer, who approves it (perhaps after fixing it) or turns it
down with a note; you can then fix it and send it again. Follow it, and talk with the reviewer, on
its proposal page. Trusted contributors' changes go live at once. Every change is kept in the word's
public history with its author, and can be reverted.

Changes to `data/sources/sources.json` (the source registry) and to code still go through pull
requests. Sign off every commit (`git commit -s`) and run `bun run check` first.

## Working with the data locally

Build a database from a download, or run the importers (see [data-sources.md](data-sources.md)):

```sh
bun run shobdayon load shobdayon-entries.jsonl   # fill an empty database from a download
bun run shobdayon validate                        # check it
bun run shobdayon export                          # write the download files to data/exports/
```

## Changing the database schema

Every database runs every migration, and a merged one can never be changed or removed. So think
first, and keep them few.

**Before you make one**, agree on the change in an issue and ask:

- Is a new table or column needed? Something that can be worked out from existing data, or that is a
  setting or interface text, does not need one.
- Is the design finished? Settle the names, types, checks, indexes and what happens on delete.
- What else will this feature need? Put it all in the same migration.
- What happens to the rows that already exist?

**One pull request adds at most one migration.** If the design changes while you work, replace the
migration (see below) instead of adding another:

1. Edit `src/db/schema.ts`.
2. Run `bun run db:generate --name <what-it-does>`, for example `--name word-of-the-day`.
3. Read the SQL in `drizzle/`. A table rebuild (`__new_<table>`) must not touch `search_terms` (it
   would lose the English search triggers), and a rebuilt table loses `STRICT`/`WITHOUT ROWID`.
4. Commit `schema.ts` and everything new in `drizzle/`. Never edit those files by hand.

To replace a migration that is **not merged yet**, restore `drizzle/` to how it is on `main` (delete
your `.sql` file and its snapshot, and undo the change to `meta/_journal.json`) and generate again. A
local database that already ran the old one must be restored from the `.backup-<time>` copy next to
it.

`bun test` fails if `schema.ts` and the snapshot disagree.

## Commands

```sh
bun run shobdayon validate [--strict] [--format text|json] [--data <dir>] [--db <file>]
bun run shobdayon load <file.jsonl> [--data <dir>] [--db <file>]
bun run shobdayon export [--output <dir>] [--data <dir>] [--db <file>]
bun run shobdayon media prune [--days <n>] [--dry-run] [--data <dir>] [--db <file>]
bun run shobdayon schema build
bun run shobdayon schema check
```

`--data` is the directory with the source registry and media files (default `data/`). `--db` is the
database (default: `data.db` in the settings, else `<data>/shobdayon.db`).

Exit codes: 0 is OK. 1 means errors (or any warning under `--strict`), a refused or invalid `load`,
or out-of-date schema files (`schema check`). Warnings alone exit 0. 2 means a usage or IO failure
(such as a missing database), or an internal error.

`load` only fills an empty database and is all or nothing: if any line has an error, it loads
nothing and lists the problems by line number. It does not check that media files exist, because a
download does not include them; run `validate` afterwards.

## Duplicate keys and exact numbers

If the registry or a line given to `load` repeats a key in the same object, it is a `json-parse`
error naming the key and its JSON pointer. The same applies to a number that cannot be represented
exactly, such as `12345678901234567890`: store it as a string.

## Review statuses

`review.status` is one of:

- `draft`: work in progress. A draft may have no senses.
- `review`: ready for a reviewer.
- `approved`: accepted. Record `reviewed_by` and `reviewed_at`.
- `rejected`: not accepted. Record `reviewed_by` and `reviewed_at`.

## Validation rules

Every finding has a code, a severity, what it is in (an entry ID, or `sources/sources.json`), a
JSON pointer and a message. `--strict` turns
warnings into errors. The source registry is checked too: schema, duplicate source IDs, and that
`shobdayon` is present.

### Errors

| Code | Rule |
|---|---|
| `json-parse` | The registry (or a `load` line) is not valid UTF-8 JSON, repeats a key in one object, or has a number that cannot be represented exactly |
| `schema` | A schema violation (one finding per problem, with a JSON pointer) |
| `duplicate-id` | An entry or child ID appears more than once in the dataset |
| `child-id-scope` | A child ID is not prefixed by its parent's ID |
| `unknown-source` | A citation or `extensions` key names an unregistered source |
| `missing-provenance` | An item has no effective citation |
| `empty-meaning` | A sense has no definition and no glosses |
| `no-senses` | A non-draft entry has no senses |
| `example-citation` | A `quoted` or `adapted` example has no citation of its own to a source, other than `shobdayon`, whose licence allows reuse |
| `relation-target` | The target entry or sense does not exist, or the sense is not in the target entry |
| `relation-self` | A relation targets its own sense |
| `audio-missing` | The audio file is not found under `data/audio/` |
| `audio-path` | The audio path is absolute, has `..`, or has the wrong extension |
| `image-missing` | The image file is not found under `data/images/` |
| `image-path` | The image path is absolute, has `..`, or has the wrong extension |
| `unicode-invalid` | An unpaired surrogate, U+FFFD or a control character |
| `not-nfc` | A text field is not in NFC |

### Warnings

| Code | Rule |
|---|---|
| `duplicate-lemma` | The same lemma is on several entries without distinct `homograph` values |
| `possible-duplicate` | Different lemmas have equal comparison keys (see [unicode.md](unicode.md)) |
| `unicode-suspicious` | Zero-width or soft-hyphen characters, stray joiners, edge or repeated whitespace |
| `lemma-script` | The lemma has no Bengali character |
| `unresolved-relation` | A relation target is given as `{ lemma }` |
| `restricted-source` | Cites a source whose `redistribution` is not `allowed`; excluded from public release |
| `image-license` | An image's `spdx` is null or not on the allow-list; excluded from public release |
| `review-incomplete` | `approved` or `rejected` without `reviewed_by` or `reviewed_at` |
| `unknown-label` | A sense label is not in the controlled list |
