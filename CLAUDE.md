# Shobdayon: guide for Claude

Shobdayon (শব্দায়ন) is a community-built Bangla dictionary project. The main goal is a public
website where anyone can see a word's meanings, origin, English meaning, synonyms, antonyms,
pronunciation, history and images. Later sections are planned for regional dialects, old manuscripts
and more. Anyone can contribute content (through the site) or code (through this repo). The word
data is open (CC BY-SA 4.0) and downloadable. Code is MIT.

## Working rules

- **Ask, don't guess.** If a decision changes what gets built (data model, licences, URLs, names), ask the owner first.
- **Keep it simple.** No abstractions, dependencies or infrastructure without a clear reason.
- **Never commit, push or open PRs unless asked.** Commits need a DCO sign-off (`git commit -s`).
- **One agent at a time.** Do the work inline; no parallel or reviewer subagents.
- **Latest dependencies**, pinned to exact versions (no `^`). `bun.lock` is committed.
- **Private notes go in `.planning/`** (gitignored): design docs, plans, specs, scratch files. Never put them in `docs/`.
- **Never invent data.** No made-up definitions, etymologies, citations or licence facts. AI-written text is never verified content, and sample entries belong only in `tests/fixtures/`.
- **Personal data is stored encrypted.** A new column with personal data goes through `seal`/`unseal` (`src/auth/crypto.ts`) and is added to `rekeyAccounts`. Never log keys, emails or decrypted values.
- **Few migrations, thought through.** Before creating one, show the owner the planned tables and columns and ask. One migration per feature or pull request, holding everything it needs; while it is unmerged, replace it instead of adding another. Never change a merged one. See "Changing the database schema" in `docs/contribution-guidelines.md`.
- **Schema changes go through Drizzle.** Edit `src/db/schema.ts`, run `bun run db:generate --name <what-it-does>`, read the generated SQL, commit both. Drizzle cannot express `STRICT`, `WITHOUT ROWID` or the search index and triggers, so tables added later are not `STRICT`. Check the SQL for a rebuild (`__new_<table>`) of `search_terms`; `open.ts` refuses it. Back up before changing the real database.

## Commands

```sh
bun install
bun run check                     # typecheck, lint, tests, schema check
bun test                          # tests only
bun run shobdayon validate [--strict] [--format text|json]   # the database (errors fail; warnings are review work)
bun run shobdayon schema build    # regenerate schema/*.json after editing src/schema/
bun run db:generate --name <what-it-does>   # after editing src/db/schema.ts: write the next migration into drizzle/ (read the SQL; never edit it)
bun run shobdayon fetch <source>  # download + filter one source into sources/ (network)
bun run shobdayon import <source> [--dry-run]  # sources: wiktionary-en, wikidata-lexemes, wiktionary-bn
bun run shobdayon export          # public download (JSONL + sources.json) into data/exports/
bun run shobdayon load <file.jsonl>  # fill an empty database from a download
bun run shobdayon backup [--output <dir>]   # checked, compressed database copy + new uploads (default data/backups/; daily in Docker)
bun run shobdayon logs [--days 1]   # what happened on the site: failed requests, slowest pages, emails (from data/logs/)
bun run shobdayon media prune [--days 7] [--dry-run]   # delete old uploads nothing uses
bun run shobdayon text import|export <dir>   # interface text <-> <dir>/bn.json, en.json (import: the files win)
bun run shobdayon user create <username> <email> [--role superadmin]  # password from $SHOBDAYON_PASSWORD or a prompt
bun run shobdayon user rekey      # encrypt account data with the first key in $SHOBDAYON_DATA_KEYS (also runs before the site starts)
bun run web:build                 # server build in web/dist/ (cd web && bun install first)
bun run web:start                 # run it (database from the settings, default data/shobdayon.db)
bun run web:dev
docker compose up -d --build      # deploy: the Bun server + daily backup; ./data and ./config mounted
docker compose -f compose.local.yaml up -d   # development: Mailpit
```

Secrets and server options come from environment variables; every one is explained in `.env.example` (add new ones there).
Settings come from `config/settings.json` and `config/settings.<SHOBDAYON_ENV>.json` (all gitignored
except `settings.example.json`). Every data command takes `--data <dir>` (registry and media) and
`--db <file>`, defaulting to the settings.

Exit codes: 0 ok, 1 findings / refused load / out-of-date schema, 2 usage or IO failure.

## Repository map

- `src/schema/`: TypeBox definitions (the data model), vocabularies, schema generation.
- `src/config/settings.ts`: reads and checks the settings files.
- `src/text/`: Unicode and Bengali text helpers, JSON pointer helper; `i18n.ts` holds interface text (table `localizations`, served from memory; import/export as JSON).
- `src/db/`: the SQLite database (through Drizzle ORM), the master copy of the word data. `schema.ts` (every table in TypeScript, the model), `open.ts` (opens, backs up, migrates, refuses databases older than the baseline; exports `Db` and `Connection`), `entries.ts` (entry ↔ tables, prepared statements), `health.ts` (behind `/api/health/`), `sources.ts`, `id-maps.ts`.
- `drizzle/`: migrations and snapshots (`0000_baseline.sql`, hand-written, is the whole schema before the first release; it replaced ten migrations). In git, never edit by hand, like `schema/`. The Dockerfile copies it.
- `src/search/`: `sound.ts`, how a Bangla word or Latin typing sounds and how far apart two sounds are. Used by the index (`src/db/search-index.ts`; raise its `VERSION` when sounds change) and the website's ranking (`web/src/lib/search.ts`).
- `src/media/`: uploads (pictures and recordings in the word editor). `image.ts` and `audio.ts` decide what a file is from its bytes and strip metadata, `store.ts` writes `data/images|audio/<ab>/<hash>.<ext>` and the `media_files` ledger, `uploads.ts` turns the form's file inputs into rows and rejects files the person did not upload, `access.ts` says who may fetch a file, `prune.ts` removes unused ones. Every upload is CC BY-SA 4.0, credited to the uploader; `items.ts` builds those items, the form never carries licence or author.
- `src/backup/`: `backup.ts` copies the database (read-only, `VACUUM INTO`, integrity check, gzip) and new uploads, and says which old copies to delete. Restoring is in `docs/deployment.md`.
- `src/edit/`: versions, proposals, word actions, `checking.ts` (the next unchecked word, approve, undo, skip; page `/admin/review/check/`), comparison, editor form (`form.ts`), `guide.ts` (short forms for one contribution, `?task=`; web side in `web/src/lib/guide.ts`), and `attribution.ts` (the simple editor layout cites new and changed items to the contributor or the source they name; origins are never credited to Shobdayon).
- `src/lists/`: what maintainers manage in the portal. `sources.ts` (sources added there; the ones in `data/sources/sources.json` are read-only), `terms.ts` (usage labels and regions, table `list_terms`). The website names them through `web/src/lib/names.ts`.
- `src/content/`: editable site pages (the Bangla language page): `doc.ts` (safe rich-text JSON to HTML, never stored HTML), `pages.ts` (versions, proposals, review).
- `src/auth/`: accounts. `permissions.ts` (the only place role rules live), `users.ts`, `sessions.ts`, `tokens.ts`, `flows.ts` (register, verify, login, reset), `audit.ts` (closed list of actions), `crypto.ts` (encrypted columns and lookup hashes), `rekey.ts` (moves stored values to the current key). Shared by the CLI and the website.
- `src/limits/`: `rate-limit.ts` (the counter, also used by sign-in; `visitorKey` says what an IP counts as), `request-limits.ts` (limits on every request, applied in the web middleware through `web/src/lib/limits.ts`).
- `src/reports/reports.ts`: public reports and suggestions (`/reports/`): who may post, see, close and hide. Visitors' reports wait for approval; reading functions take the viewer and leave out what they may not see.
- `src/logging/`: `logger.ts` (daily JSON Lines in `data/logs/`; errors as code, class and place, never the message), `summary.ts` (what `shobdayon logs` prints). In tests give code its own `FileLogger`: the shared `logger` writes to the real `data/logs/`.
- `src/mail/`: Nodemailer uses Mailpit locally and Resend SMTP in Production. An explicit `mail.smtpUrl` overrides either default.
- `locales/`: `bn.json`, `en.json`, the exported copy of the interface text (the database is the master copy).
- `src/store/`: JSON decoding (duplicate keys, inexact numbers), canonical JSON form, export file names.
- `src/validation/`: schema validator, per-entry rules, cross-entry rules, report.
- `src/import/`: importers. `fetch.ts` downloads, `sources/*.ts` adapt one source each into `Contribution`s, `apply.ts` merges them into entries (IDs via the database's import tables, never overwriting human edits).
- `src/cli/`: the `shobdayon` command (thin layer: arguments, output, exit codes).
- `schema/`: generated JSON Schema files. Never edit them by hand.
- `data/`: source registry (`sources/sources.json`, in git), audio, images; and, gitignored, `shobdayon.db` and `exports/`. Word data is not in git.
- `sources/`: raw downloads and import reports (gitignored).
- `web/`: the Astro website (own package.json). server-rendered under Bun; `src/lib/db.ts` holds the connection and queries; `src/middleware.ts` puts the signed-in user in `Astro.locals` and serves `/media/...` (`src/lib/media.ts`; a page route cannot, because of the trailing-slash rule); `src/lib/auth.ts` has cookies, limiters and `requireUser(Astro, permission)`; `src/lib/security.ts` has the security headers and the only two inline scripts (the policy blocks any other; not in `web:dev`); account pages post to themselves; the admin portal is `src/pages/admin/` with `layouts/Admin.astro`; styles in `src/styles/`, one file per area, imported in order by `global.css` (keep the order: later rules win); pages in `src/pages/`, search results are HTML from `/search/` (`/api/search.json` serves the word editor); interface text by key with the global `t("area.key", params)` (no import; `src/lib/text.ts`, declared in `env.d.ts`), in the request's language from the `lang` cookie (`num()` and `codeName()` in `src/lib/text.ts` follow it too); never write interface text in a page, add a key to both locale files.
- `Dockerfile`, `compose.yaml`: deployment, behind a reverse proxy managed outside this repo (the site joins its Docker network as `shobdayon`, no public port). `compose.local.yaml`: Mailpit for development. The image holds code only; `./data`, `./sources` and `./config` are mounted.
- `docs/`: public docs for contributors. `tests/`: unit, integration, fixtures.

## Coding style

- **Language:** TypeScript on Bun, strict mode. No `any`, no non-null assertions (`!`), no `@ts-ignore`. Data from outside enters as `unknown` and is narrowed by validation.
- **Formatting:** Biome. 4-space indent for code and config, line width 100. Run `bun run lint`. To fix formatting use `biome format --write src tests`. The canonical entry JSON (exports) is produced by `canonicalizeEntry`, never by Biome.
- **File layout,** top to bottom:
  1. imports
  2. exported types, then private types
  3. constants
  4. exported functions (the public API)
  5. private helper functions
  Similar functions sit next to each other.
- **Exception: schema definitions** (`src/schema/entry.ts`, `source.ts`) are ordered by dependency, because each definition uses those above it.
- **Regions:** `// #region Name` / `// #endregion` are fine for grouping in longer files (roughly 150+ lines). Use two or three at most per file; don't wrap a whole short file in regions.
- **Purity:** the validation core (`checkEntry`, `checkDataset`, `checkEntryValue`) is pure. No printing, no `process.exit`, and no filesystem access except through injected callbacks. Only `src/cli/` prints and picks exit codes.
- **Comments:** short and concise. Explain why, not what. Exported functions get a one- or two-line doc comment when the name alone isn't enough.
- **Unicode in source:** write invisible or encoding-sensitive characters (ZWJ/ZWNJ/ZWSP, BOM, precomposed য় ড় ঢ়) as `\uXXXX` escapes, never literally, and keep `.ts` files NFC. `tests/unit/style.test.ts` enforces this. Note for Claude: escapes typed into tool parameters arrive as literal characters; write them through a script with a doubled backslash, then run the style test.
- **Database code:** use Drizzle's builder (`db.select()`, `insert`, `update`); `sql` only for small fragments Drizzle has no builder for (FTS5 search, `substr`, `json_valid`). Functions take `db: Db` (a transaction is also a `Db`). `.get()` returns `undefined` when there is no row, not `null`. Hot paths (`writeEntry`, `readEntries`) use prepared statements; time `load` and `validate` before changing them. Tests insert rows with Drizzle too.
- **Errors:** IO and unexpected failures become `DatasetIOError` (CLI exit 2). Data problems are findings, and the finding codes in `src/validation/types.ts` are a closed list. Each code has its severity in `FINDING_SEVERITY` and is documented in `docs/contribution-guidelines.md`.
- **Tests:** `bun test`. Assert the code, the JSON pointer path and the severity, not just "some error". Tests never write to the real `schema/` or `data/`; use temp dirs and databases (`tests/helpers/dataset.ts`).

## Data rules (short version; details in `docs/data-model.md`)

- Entry IDs: `bn:` plus six digits, or seven or more digits with no leading zero. IDs are never reused.
- Every item needs a citation, either its own or inherited from its sense or entry. Audio, images and etymologies need their own.
- Text is stored in Unicode NFC. ZWJ/ZWNJ are meaningful in Bengali and are never stripped. `extensions` hold original source data and are exempt from NFC.
- Only sources with a licence compatible with CC BY-SA 4.0 go into the public data. If the licence is unclear, the source is excluded.
