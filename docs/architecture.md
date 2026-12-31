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

SQLite through `bun:sqlite` (built into Bun) with [Drizzle ORM](https://orm.drizzle.team): the
tables are described once in TypeScript (`src/db/schema.ts`) and queries are typed from that
description. WAL mode lets the website read while an import writes; foreign keys are on.

- **Tables** mirror the data model one to one (see [data-model.md](data-model.md)): `entries`,
  `senses`, `sense_glosses`, `sense_labels`, `examples`, `relations`, `images`, `forms`,
  `form_features`, `pronunciations`, `etymologies`, `citations` and `sources`. Arrays become child
  tables with a `position` column, so order is kept. Every child row cascades from its entry.
- **Citations** are one table; `owner` is the ID of the entry or item cited. Relations and audio have
  no ID in the model, so they use `<sense id>#r<position>` and `<pronunciation id>#audio`.
- **Search:** `entries.search_key` (indexed) for Bangla prefix search; an FTS5 index over English
  glosses and definitions (`search_terms` feeding `search_en` through triggers). Inflected forms use
  `forms.text`, with `forms.normalized` for the few whose comparison key differs.
  `search_keys` holds how each headword and form sounds (`src/search/sound.ts`), looked up by its
  consonants. `search_uses` counts how often the dictionary's own definitions and examples use each
  word, so that জল ranks above নীর. All of it is derived: it never enters exports. `writeEntry`
  keeps the sounds current; the counts change only with a rebuild. Increment `VERSION` in
  `src/db/search-index.ts` when the sounds change. `bun run web:start` and `bun run web:dev` run
  `src/cli/prepare-search.ts` first, which rebuilds an older index (a few seconds). If that fails,
  the site still finds words by spelling, form and English. A custom launcher must run it too.
- **Import memory:** `import_records` and `import_items` remember which entry and item each source
  record became, with a content hash, so re-imports reuse IDs and never overwrite human edits.
- **Migrations:** `src/db/schema.ts` is the model. `bun run db:generate` compares it with the last
  snapshot and writes the next migration into `drizzle/` (committed, never edited by hand). Writers
  apply pending migrations when they open the database (`src/db/open.ts`); the website opens it
  read-only and refuses a database that is not fully migrated. An existing database is copied to
  `<db>.backup-<time>` before it is migrated. `drizzle/0000_baseline.sql` builds the whole schema as
  it stood before the first release. It is written by hand, because Drizzle cannot express `STRICT`,
  `WITHOUT ROWID`, the English search index and its triggers. Tables added later, and tables Drizzle
  rebuilds, are not `STRICT`. The baseline replaced ten earlier migrations and keeps the time of the
  last one in `drizzle/meta/_journal.json`: databases that ran all ten count as up to date, and older
  ones are refused unchanged. When to add a migration is in
  [contribution-guidelines.md](contribution-guidelines.md#changing-the-database-schema).
  Migrations run with foreign keys off (a table rebuild would otherwise cascade-delete the child
  rows) and fail if they leave new rows pointing at missing rows; a migration that rebuilds
  `search_terms` is refused, because that would drop the search triggers.
- **History and proposals:** `entry_versions`, `proposals`, `proposal_comments`, and
  `users.deleted_at`. See [Editing, review and history](#editing-review-and-history).

`src/db/entries.ts` converts between the `LexicalEntry` shape (used by validation, export and the
website) and the tables: `writeEntry` replaces an entry's rows, `readEntry` and `readAllEntries`
assemble entries back. Reading everything takes one query per table, so the full dataset loads in
seconds. Writing and reading use statements prepared once per connection; building a Drizzle query
per row made `load` over 50% slower.

## Website

`web/` is an Astro site rendered by a Bun server on every request (`@astrojs/node` in standalone
mode, run with Bun because of `bun:sqlite`). `src/lib/db.ts` holds the queries.

- Word pages `/word/<id>/`, browse pages `/browse/<letter>/`, about and download pages, and a 404.
- Search: `search()` in `src/lib/search.ts` finds up to 12 words by spelling, inflected form, sound
  (misspelled Bangla, or Bangla typed in Latin letters) and English meaning, and ranks them together:
  how close the match is, then how common the word is. Rough guesses show only when nothing else fits.
  Results show in a dropdown under the search box (`components/Search.astro`, `scripts/search.ts`),
  which is in the top bar, or larger on the home page. The
  server renders the list (`components/SearchResults.astro`) for `/?q=` and, while someone types, for
  `/search/?q=`, which returns the list alone. The word editor uses the plainer
  `/api/search.json?q=`: up to 20 rows, headwords by prefix or English glosses.
- The website fills missing search labels from the locale files on first use, preserving existing
  translations.
- Interface text comes from the database by key (`t("area.key")`), in the language chosen with the
  switch (a `lang` cookie, Bangla by default). See [Interface text](#interface-text).
- Unreviewed entries carry a badge; every page names its sources and their licences.
- Downloads `/download/shobdayon-entries.jsonl` and `/download/sources.json` stream the files the
  last `shobdayon export` wrote to `data/exports/`.

## Accounts and roles

Accounts live in the same database (`users`, `sessions`, `email_tokens`, `audit_log`)
and every rule lives in `src/auth/`, which the website and the CLI share.

- **Roles,** lowest first: contributor, trusted contributor, maintainer, admin, super admin.
  `permissions.ts` maps each permission to the lowest role that has it. Admins manage people up to
  maintainer and grant roles up to maintainer; only a super admin manages admins. Nobody manages
  their own account, and the last active super admin cannot be demoted or disabled.
- **Statuses:** active, suspended until a date (it ends by itself), blocked. Suspending or blocking
  signs the person out everywhere.
- **Passwords** are hashed with argon2id (`Bun.password`); 10 to 200 characters, not the username
  or email.
- **Encryption** (`crypto.ts`): `users.email`, `users.password_hash`, `audit_log.ip` and the details of
  `user.*` audit actions are stored as `enc:<key id>:<data>`, AES-256-GCM with a new nonce per value
  and the column name authenticated. `email_key` and `username_key` hold `<key id>:<HMAC-SHA-256>`, so
  sign-in and the uniqueness rule work without readable values. Usernames themselves are public and
  stay readable. `rekey.ts` brings everything under the current key in one transaction, then rewrites
  the file so no old value stays in its free space; it runs before the web server starts and before
  `user` commands. Encryption protects copies of the database, not a server someone else controls.
- **Email verification** is required for sign-in and existing sessions. The public form at
  `/verify/` lets an unverified user request a new link without signing in. It limits requests
  by account and IP. A password reset does not verify an email address.
- **Sessions:** a random token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` over HTTPS); the
  database keeps only its SHA-256. Thirty days, extended on use. Email links work the same way, once,
  for 24 hours (verification) or 1 hour (reset). Opening one changes nothing until a button is
  pressed, because mail scanners open links. Finished sessions and used or expired links are deleted
  when the next one is made.
- **Abuse limits:** sign-in, reset and registration attempts are counted per IP and per account in
  memory; form posts from other sites are refused by Astro's origin check. Sign-in allows 10 attempts
  in 15 minutes per IP, and 100 per account from all addresses, so nobody can lock someone else out
  from one address. The answers to reset and verification requests don't wait for the email.
- **Security headers** (`web/src/lib/security.ts`, added in the middleware): a content security policy
  lets only the site's own scripts run and no other site frame a page. The layout's two inline
  scripts are allowed by hash; any other inline script is blocked. The development server sends none
  of these headers, so check a new script in a build.
- **Request limits** (`src/limits/request-limits.ts`, checked in the middleware): 600 requests a minute, of
  which 300 searches and 30 form posts (120 for reviewers), per account when signed in and per IP address otherwise. An
  IPv6 /64 counts as one address. Over the limit the answer is 429 with `Retry-After`, and only a
  visitor's first refusal in a minute is logged. Static files are not counted. The counts are in
  memory, so they restart with the site. The address comes from the reverse proxy, which
  must replace any `X-Forwarded-For` a visitor sends (Caddy does). So `site.domain` must be set
  (without it every visitor has the proxy's address and shares one limit), and the Bun server's port
  must never be public. An attack from thousands of addresses needs a service in front of the site,
  such as Cloudflare; Caddy would then need `trusted_proxies` to see visitors' addresses.
- **Audit log:** registrations, verifications, sign-ins (and failures), sign-outs, password changes
  and resets, role and status changes, each with who, whom, when, IP and details (a reason for admin
  actions). IP addresses and the names typed at failed sign-ins are deleted after 90 days
  (`RECORD_DAYS` in `audit.ts`), when the site opens the database and once a day after that.
- **Admin portal** (`/admin/`): dashboard, review queue, interface text, users (search, role,
  status) and the audit log, each shown only to roles that may use it. Users are found by part of a
  username or by a full email address.
- **Deleting an account** (from `/account/`, with the password): email, password and username are
  erased (the username becomes `deleted:<id>`, which registration cannot produce), the account is
  blocked with `deleted_at` set, and its sessions and email tokens go. Pending proposals are
  withdrawn. Versions, comments, reports and audit entries keep the ID and show "deleted user".

## Editing, review and history

`src/edit/` holds the rules as plain functions over the database, shared by the website and the
importer.

- **Versions** (`history.ts`): each change to a word stores the whole word as canonical JSON in
  `entry_versions`, numbered 1, 2, 3… with time, author, reviewer, kind and reason. History is
  append-only. The first time a person changes a word, the word as it was is stored first as a
  `baseline`; words nobody has edited have no versions. Every change to a live word goes through
  `commitChange`, which checks the version the editor started from (a second save from the same
  start fails as stale instead of overwriting), writes the live tables and appends the version in
  one transaction. Item IDs and entry numbers are never reused: new ones are above any found live,
  in the history or in the import tables.
- **Proposals** (`proposals.ts`): contributors' changes wait in `proposals` until a maintainer
  approves them (optionally after fixing them in the editor) or turns them down with a note. One
  pending proposal per person per word, at most 20 pending per contributor. Approval is refused when
  the word changed after the proposal started, unless the reviewer confirms they merged the newer
  changes. Comments are visible to the author and to reviewers.
- **Direct edits and word actions** (`words.ts`): trusted contributors and above publish at once.
  An edit by a non-reviewer to a checked word sends it back to the queue (`review`); a maintainer's
  "the whole word is checked" marks it `approved`. Maintainers remove words (the live rows go, a
  `remove` version keeps the word, and its page answers 410), restore them, and revert to an earlier
  version (written as a new version; history is never rewound). These also go to the audit log.
- **Layouts and sourcing** (`attribution.ts`, `form.ts`): the editor has a `simple` layout
  (the form's `view` field; contributors' default, a cookie remembers a choice) and a `full` one
  (every field, maintainers' default). The simple layout has no citation rows and no relation rows:
  an item keeps its citations from the base when the form has none, relations are posted as word
  lists (`rel_synonym`, ...), and fields it does not show keep their values. On save, `attribute()`
  credits new items with "Added by <name>" and changed ones with "Edited by <name>" (source
  Shobdayon, which needs the declaration box), or with the registry source the person picked and
  the page or link they typed. Origins are never credited to Shobdayon, and pictures and recordings
  keep the citations they got when uploaded. A reviewer approving a proposal is not credited.
- **Short forms** (`guide.ts`, `web/src/lib/guide.ts`): `?task=variant|example|meaning|synonym|sound|fix`
  on the edit page and `?task=new` on `/word/new/` ask for one contribution instead of showing the
  whole word. `guidedEntry()` adds it to the live word and credits it, and the result goes through
  the same validator, proposals and direct edits as the editor. The form works without scripts: the
  answers travel in hidden fields from the questions to the check step. A contributor who already
  has a pending proposal for the word is sent to it.
- **Comparison** (`compare.ts`): field by field, items matched by ID, for proposal and history pages.
- **Editor form** (`form.ts`): bracketed field names (`senses[0][examples][1][text_bn]`) to and from
  an entry, including the pictures and recordings of a word (see Media below). `extensions` are carried over unchanged.
- **Imports** still change only draft words; when they change a word that has history, they append
  an `import` version.

Pages: `/word/<id>/edit/` and `/word/new/` (the editor), `/proposals/<id>/`, `/word/<id>/history/`
and `/word/<id>/history/<n>/` (public), `/admin/review/` (the queue: proposals, and words never
checked), `/account/contributions/`, and the contributions list on `/u/<username>/`.

**Checking words one by one** (`src/edit/checking.ts`, `/admin/review/check/`). A reviewer sees the
next unchecked word and approves it (A), opens it in the editor (F) or skips it (S). Edited words
come first, then the words the dictionary's own text uses most (`search_uses`). Words with a pending
proposal are left out. Skips are per person (`check_skips`) and come back on request. An approval is
an ordinary `check` version, so it is refused when the word changed after it was shown, and the
person who gave it can undo it while it is the word's last version and changed nothing else.

## Reports and suggestions

`src/reports/reports.ts` (tables `reports` and `report_replies`) is a small public issue tracker at
`/reports/`: word corrections, site issues, missing words and suggestions.

- **Posting:** a signed-in person's report is public at once. A visitor's has no author and is
  `waiting`, seen only by maintainers, until one approves it. Replies need an account. At most 10
  reports and 30 replies an hour per person, and a hidden form field catches simple bots.
- **Closing:** maintainers can close any item as duplicate or not planned and can reopen it.
  Corrections and site issues can be fixed or unverified. Suggestions and word requests can be implemented.
  Authors can edit and withdraw their own open reports.
- **Hiding:** maintainers hide a report or reply, which takes it off the public site and can be
  undone. Nothing is deleted, so report numbers are never reused.
- **Privacy:** no IP address or email is stored, and reports are not in the public download. The
  pages are marked `noindex`, so posting links for search engines gains nothing. Text is shown as
  written. The optional URL field accepts HTTP(S) links without credentials. The server never
  fetches them, and the page marks them as user-generated links with no referrer. `linkText` shows
  their letters readable and leaves everything that could disguise an address encoded.

`getReport` and `listReports` take the person looking and leave out what they may not see, so pages
need no checks of their own. A word page lists its five newest open reports.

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
| `src/db/` | Database: schema, opening and migrating, entries, sources, import memory |
| `drizzle/` | Generated migrations and snapshots (never edited by hand) |
| `src/auth/` | Accounts, roles, sessions, audit log |
| `src/limits/` | Request and attempt limits |
| `src/reports/` | Public reports and suggestions |
| `src/edit/` | Versions, proposals, word actions, comparison, editor form |
| `src/media/` | Uploads: content checks, metadata stripping, storage, who may fetch a file, pruning |
| `src/store/` | JSON decoding, canonical serialisation, export file names |
| `src/validation/` | Schema validator, entry and dataset rules, report |
| `src/import/` | Fetching sources, adapters, applying contributions |
| `src/backup/` | Copies of the database and uploads, and which old copies to delete |
| `src/logging/` | The site's log, and the summary of it |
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
embedded at build time, but it reads migrations from a `drizzle/` directory next to it (or in the
repository), so ship that folder with it. `schema build` and `schema check` need the repository's `schema/`
directory, so run them from a checkout.

Dependencies are kept minimal: `typebox`, `ajv`, `ajv-formats`, `nodemailer` and `drizzle-orm` at
runtime, plus Biome, TypeScript, `drizzle-kit` and `@types/bun` for development. The website adds Astro, `@astrojs/node` and two font packages.

## Hosting and CI

The repository is hosted on GitHub and CI is GitHub Actions (`.github/workflows/ci.yml`): a `check`
job runs `bun run check`, a `web` job builds the website, and on pull requests a `dco` job checks
every commit for a `Signed-off-by` line.

## Media

Pictures (per meaning) and recordings (per pronunciation) are uploaded in the word editor, as
files in the same form as the text, so they are part of the same save and the same proposal
(`src/media/`).

- **Checking.** `src/media/image.ts` and `audio.ts` decide the type from the file's bytes (JPEG,
  PNG and WebP up to 5 MB and 6000 px, not animated; Ogg Opus up to 2 MB and 30 s) and never trust
  names or browser types. Photos lose EXIF, XMP, IPTC and comments (only the orientation is kept);
  PNG keeps an allow-list of chunks; WebP loses EXIF and XMP. Nothing is decoded or resized.
- **Storage.** `data/images/<ab>/<32 hex of the SHA-256>.<ext>` and `data/audio/...`, written
  atomically; the entry stores the part after `images/` or `audio/`. Table `media_files` records
  who uploaded what, per uploader.
- **Credit and licence.** Every upload carries CC BY-SA 4.0, with the uploader as author or
  contributor and a citation to the `shobdayon` source. The server builds these (`items.ts`); form
  fields cannot set them. The upload needs the declaration box ("I made this and release it...").
- **Forged fields.** A new item may only name a file its saver uploaded (`foreignFiles`), even when
  the word already has that file, so nobody can add someone else's picture under their own name.
- **Serving.** `GET /media/images|audio/<file>` is answered by the middleware. A file a published
  word uses is public (immutable cache); a pending one is shown only to its uploader and to
  maintainers and above (`no-store`). Audio supports `Range`. `nosniff` and a locked-down CSP.
- **Limits.** 30 uploads per person per 24 hours, 10 files per save, 12 MB per request
  (`MAX_REQUEST_BYTES` in `src/limits/request-limits.ts`; over it the answer is 413).
- **Cleanup.** `shobdayon media prune` deletes ledger files older than seven days (default) that
  no live word, saved version or proposal names. Files not in the ledger are never touched.
- **Backups.** Media is not in the database, and the files never change once written, so
  `shobdayon backup` copies each one once.

## Backups

`src/backup/backup.ts`, run by `shobdayon backup` and once a day by the `backup` service in
`compose.yaml`. Restoring is described in [deployment.md](deployment.md#backups).

- The database is opened read-only and copied with `VACUUM INTO`, so the site can keep writing and a
  backup never migrates or changes it. The copy goes through SQLite's integrity check, is compressed,
  and gets its final name only when complete.
- Uploads are copied after the database, so every file the copy names is there.
- Old copies are deleted only after a new one succeeded. Periods are counted by the copies that
  exist, not by the calendar, so nothing expires while backups are failing.

## Sources and word lists

Maintainers manage two things in the admin portal (`src/lists/`).

- **Sources** (`sources.ts`, `/admin/sources/`). A source whose ID is in
  `data/sources/sources.json` is read-only there. Others are added, changed and (while nothing
  cites them) deleted in the portal; they exist only in the database. `validate` accepts both, and
  `load` also reads the `sources.json` beside a dump.
- **Word lists** (`terms.ts`, `/admin/lists/`): usage labels and regions, table `list_terms`. A row
  for a built-in code overrides its interface-text name; a retired term stays valid on the words
  that have it and is not offered again. The public download carries the codes, not the names.
  Parts of speech, form types, relation types and example kinds stay in code, because the published
  JSON Schema lists them.

## Planned, not built

- Design settings in the admin portal.
- A public API.

## Settings

`src/config/settings.ts` reads built-in defaults, then `config/settings.json`, then
`config/settings.<Environment>.json` (`SHOBDAYON_ENV`, default `Development`), key by key. Each file is
checked against a schema: an unknown key or a wrong type stops start-up with the file and key named.
All settings files are gitignored except `config/settings.example.json`, which holds the defaults.

| Key | Default | Meaning |
|---|---|---|
| `data.dir` | `data` | Data directory: source registry, media, exports. Relative to the repository root. |
| `data.db` | `null` | Database file; `null` means `<data.dir>/shobdayon.db`. |
| `site.domain` | `null` | Public domain, such as `dict.example.org`. Read when the site is built (Astro trusts forwarded headers only for it). |
| `mail.smtpUrl` | `null` | Optional SMTP override. With `null`, Production uses Resend over TLS on port 465 with `RESEND_API_KEY`. Other environments use Mailpit at `127.0.0.1:1025`. |
| `mail.from` | `Shobdayon <no-reply@localhost>` | Sender of account emails. Use a verified domain in Production. |

The CLI's `--data` and `--db` override the data settings. `user create` accepts `SHOBDAYON_PASSWORD`.
Secrets and server options are environment variables, all explained in [`.env.example`](../.env.example).

`SHOBDAYON_DATA_KEYS` holds the encryption keys as `id:key,id:key`, each key 32 bytes in base64. The
first encrypts; the others only read older values. Production requires it. Other environments fall
back to a public development key, which every environment can read, so a local database can move to
the server and is re-encrypted there. See
[Encryption keys](deployment.md#encryption-keys).

## Operational logs

`src/logging/logger.ts` writes daily JSON Lines under `<data.dir>/logs`. The first write each
UTC day removes Shobdayon logs older than the current day and the previous 13 days.
`SHOBDAYON_LOG_LEVEL` sets the minimum severity (info, warn or error). Request and mail
events share a server-generated request ID. The account audit trail stays in SQLite.

File writes run asynchronously. If storage fails or the 2,048-event queue fills, the site
continues serving requests and reports the lost count as `logger.dropped` on recovery.
Short-lived commands should await `logger.flush()` before exiting.

An error is logged as its code, class and up to three places in this project, never its message or
full stack, which can hold secrets. `src/logging/summary.ts` turns the rows into the summary that
`shobdayon logs` prints. `/api/health/` (`src/db/health.ts`) skips the request log and the request
limits, because Docker asks it every minute.

## Interface text

The database is the master copy of the interface text (table `localizations`, one row per key and
language). `src/text/i18n.ts` loads it into memory once; pages read only from memory.

- Pages call the global `t("area.key", { name: value })` with no import; `{name}` placeholders are
  filled by the caller. The middleware runs each request inside its language (an `AsyncLocalStorage`),
  so `t` needs no request argument. A
  missing key shows the key itself and logs a warning once.
- Maintainers and above edit texts at `/admin/text/`. A save must keep the text non-blank and keep
  its placeholders, and is refused if someone else saved the same text meanwhile. Every edit and
  import is in the audit log.
- Import (on the page with a preview, or `shobdayon text import <dir>`) makes the database match the
  files exactly: new keys are added, changed texts updated, missing keys removed. A CLI import while
  the site runs needs a site restart. Export writes nested JSON with sorted keys.
- `locales/bn.json` and `locales/en.json` are the copy in git. `bun run check` makes sure both have
  the same keys and placeholders and contain every key the code uses.

Adding a key without losing texts edited on the live site:

1. Export from the live site and copy the files into `locales/`.
2. Add the key to the code and to both files; `bun run check`.
3. Commit and deploy, then import `locales` on the server.

## Deployment

Behind the reverse proxy the server sees plain HTTP; the site's domain (`site.domain`, read at build time)
is put in Astro's `security.allowedDomains`, so the forwarded host, protocol and client IP are
trusted for it and nothing else.

`compose.yaml` runs two containers from the same `Dockerfile`: `web`, the Bun server, with `./config`
mounted read-only, and `backup`. HTTPS is left to a reverse proxy that is managed separately; `web`
opens no port and joins the proxy's Docker network as `shobdayon`. `compose.local.yaml` is for
development and holds only Mailpit. The image holds only code;
the host's `./data` (database, exports, registry, media) and `./sources` (raw downloads) are mounted,
so data survives rebuilds and the `shobdayon` command can run in the same image with
`docker compose run --rm web bun run shobdayon <command>`.
