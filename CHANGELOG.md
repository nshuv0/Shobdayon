# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security

- Links in the word data must start with `http://` or `https://`. A `javascript:` link in a citation
  could run a script on the word page.
- Signing in and changing the language no longer lead to another site through a crafted `next`.
- Notes for editors show to reviewers only: not in a word's public history, and not in the download.
- Pages send a content security policy and other security headers.
- Password reset and verification requests are answered without waiting for the email; the delay
  showed whether an account exists.
- Failed sign-ins from one address no longer lock the account for its owner. The account page limits
  password attempts.
- An email is verified with a button on the page the link opens, so a mail scanner cannot use up the
  link.
- IP addresses and the names typed at failed sign-ins are deleted from the security records after 90
  days. The privacy page says so; an existing database needs `shobdayon text import` for that text.
- Comments, review notes and reasons have a length limit on the server. Used and expired email links
  and sessions are deleted.

### Added

- Regional and spoken usage: meanings, examples, forms, pronunciations and related words can say
  where and how they are used and how the contributor knows (new optional `usage`, migration
  `0001_regional_usage`; existing words are unchanged). New form type `construction` and relation
  type `expression`.
- The word page keeps related words, forms and pronunciations beside the meaning they belong to, and
  shows which form a search matched. Forms are in tables that look the same for every word: verbs by
  tense and person, with a switch between colloquial and literary, other words by number and case.
  The section is always open, and says so when a word has no forms.
- Short forms for one contribution at a time (another form, an example, a meaning, another word, a
  pronunciation, a correction, a new word), with the change shown before it is sent.
- Search in the top bar of every page; the home page keeps its larger search box.
- Basic monitoring: a health check at `/api/health/`, used by Docker; `shobdayon logs`, a summary of
  failed requests, slow pages and emails; and the class and place of an error in the log. Docker's
  own copy of the console output is limited to 30 MB for each container.
- A privacy page (`/privacy/`) and a terms page (`/terms/`), linked from the footer and the
  registration form.
- `.env.example` lists and explains every environment variable.
- For the public repository: a code of conduct, a security policy, issue and pull request templates,
  and separate guides for working on the code (`docs/development.md`) and running a server
  (`docs/deployment.md`), both moved out of a shorter README. Both logos as 2048-pixel PNGs.
- Sources and word lists in the admin portal (backend phase 3): maintainers add, edit and delete
  sources to cite (the repository's stay read-only) and add, rename or retire usage labels and
  regions (new table `list_terms`). Quoted and adapted examples now need a source whose licence
  allows reuse. The editor's region is picked from a list.
- Pictures and recordings: the word editor takes uploads (a picture per meaning, a recording per
  pronunciation) as part of the same save and review. Files are checked by content (JPEG, PNG, WebP,
  Ogg Opus), stripped of location and camera data, stored under content-hash names, always CC BY-SA
  4.0 and credited to the uploader, and served at `/media/`. Unreviewed files are visible only to
  their uploader and maintainers. New table `media_files` (migration), `shobdayon media prune`.
- Editing (backend phase 2): a word editor for every written field (`/word/<id>/edit/`,
  `/word/new/`). Contributors' changes become proposals, checked by the validator and reviewed by
  maintainers from one queue (`/admin/review/`, which also lists words never checked), with
  comments; trusted contributors and maintainers publish at once. Every change is stored as a full
  version of the word (migration 4), with a public history, field-by-field comparison, revert, and
  removing and restoring words. Imports append a version to words that have history. Profiles list
  a person's contributions, and people can delete their account (anonymised: their words stay, by
  "deleted user").

### Changed

- The Bangla interface text is rewritten in plain, everyday Bangla, with one word for each thing
  throughout. The maintainer role is called সম্পাদক in Bangla. An existing database needs
  `shobdayon text import` for it.
- The `Caddyfile` and the Caddy container are gone: HTTPS is left to a reverse proxy you run
  yourself. The site opens no port and joins the proxy's Docker network (`SHOBDAYON_PROXY_NETWORK`,
  default `caddy`) as `shobdayon:4321`. The site itself now refuses requests over 12 MB, which Caddy
  did before. Mailpit moved to `compose.local.yaml`; `compose.yaml` is for production only.
- The ten database migrations are now one, `drizzle/0000_baseline.sql`. A database that ran all ten
  works as before. An older one is refused, unchanged: open it once with the version from before this
  change. Databases from before Drizzle are no longer taken over.
- In the word editor Enter no longer submits the form, and the address gains `#preview` only for a
  preview. The homograph number accepts Bangla digits (they were silently dropped).
- A homograph number now shows beside the word, in search and browse lists, and the word page
  links the other words spelt the same. The audit log pages every 25 entries, with more room for
  time and action.
- The interface text editor lists its sections by name in five groups; a section (or a search)
  shows one row per text with Bangla and English side by side and one Save. A refused text stays in
  the box, and saved line breaks are no longer stored as CR LF.
- The admin dashboard leads with the proposals waiting and what each changes; people and activity
  are folded below. The review queue is the same list (oldest first) instead of a table, and its
  tabs show how much is waiting.
- Times read as people say them ("5 minutes ago", "yesterday", then "15 Dec") with the exact time
  on hover. Proposal and history pages describe changes in words (one block per meaning, form or
  other item, "before → after"), fold the automatic credit into one line, and show one note box with
  Approve and Reject. On the user page, changing the role and suspending or blocking are folded,
  nothing is pre-selected, and suspending or blocking needs a confirmation.
- The word editor has a simple layout (the default for contributors; maintainers start with every
  field, and "Show all fields" / "Simple view" switches without losing edits). It asks only for
  what a contributor knows: no per-item source rows (new and changed items are cited for you, to
  your own writing after a declaration or to the source you name), synonyms, antonyms and related
  words as lists of chips, usage labels as a chip picker, examples with translation and origin
  under "More", one-row pronunciations, and forms as word and type.
- The word editor is much shorter: meanings, pronunciations and origins are collapsed rows with a
  one-line summary (they open when new, short lists, or in error); "other forms" are one compact
  row each in a section that starts closed when long; citations show as one line until opened; a
  sticky outline lists the sections with counts and has "open all / close all"; the save bar stays
  in view. A word with 12 meanings and 60 forms went from about 50,000 px to 2,900 px.
- Database access moved to [Drizzle ORM](https://orm.drizzle.team) (`drizzle-orm` 0.45.4, dev-only
  `drizzle-kit` 0.31.11). The tables are described in `src/db/schema.ts`, migrations are generated
  into `drizzle/` (`bun run db:generate`) and queries are typed. Existing databases (schema version
  4) are taken over without changing any data, after a backup copy next to the file.
  `src/db/migrations.ts` and `PRAGMA user_version` are no longer used. Deployment needs `drizzle/`
  next to the code (the Dockerfile copies it).
- Settings moved from environment variables (`SHOBDAYON_DATA`, `SHOBDAYON_DB`, `SHOBDAYON_DOMAIN`,
  `SMTP_URL`, `MAIL_FROM`) to `config/settings.json` and `config/settings.<Environment>.json`,
  chosen by `SHOBDAYON_ENV`. All settings files are gitignored except an example.
- Interface text moved out of the code into the database (`localizations`), served from memory, with
  `locales/bn.json` and `locales/en.json` as the copy in git. The server now renders one language,
  chosen with the switch (a `lang` cookie).
- The admin portal opens to maintainers, showing only the sections each role may use.

- The word data moved into a SQLite database (`data/shobdayon.db`, `src/db/`), which is now the
  master copy. Entries are stored as proper tables (senses, examples, forms, citations and so on),
  with migrations tracked by `PRAGMA user_version`. The database and the per-entry JSON files are
  no longer in git; the data is published as a download instead.
- `validate` and `import` work on the database; every data command takes `--db <file>`.
  The import ID maps moved from `data/id-maps/` into the database.
- The website is rendered by a Bun server on each request, reading the database; search is a
  server endpoint (`/api/search.json`) instead of prebuilt index files.
- `bun run check` no longer runs `validate`, because the repository has no data.
- New website theme, পুঁথি: sage paper, ink green and alta red; Tiro Bangla for words and
  definitions, Anek Bangla for the interface (both self-hosted).

### Added

- Accounts (backend phase 1): registration with email verification, sign-in and sign-out, password
  reset and change, public profiles (`/u/<username>/`), five roles with server-side permission rules,
  suspend and block, an audit log, and an admin portal (dashboard, users, audit log).
  `shobdayon user create` and `user role` for the first super admin and emergencies. Email over SMTP
  (`mail.smtpUrl`, `mail.from`; new dependency `nodemailer`), printed to the log when not configured.
- Interface text page `/admin/text/` (maintainers and above): edit any text, import with a preview,
  export. `shobdayon text import <dir>` and `text export <dir>`.
- `shobdayon export` (writes `shobdayon-entries.jsonl` and `sources.json` to `data/exports/`) and
  `shobdayon load <file.jsonl>` (fills an empty database from a download).
- A 404 page; the word page shows each pronunciation once.
- A light/dark theme switch (sun and moon icon); without a saved choice the site follows the
  system setting.
- Docker deployment: `Dockerfile`, `compose.yaml` and a `Caddyfile` (Caddy with automatic HTTPS in
  front of the Bun server; the data directory is mounted from the host).

### Removed

- `shobdayon format`, the entry-file layout and the finding codes `file-path-mismatch` and
  `not-canonical-format`.

### Added (earlier in this release)

- Read-only website (`web/`, Astro): search in Bangla or English, word pages
  with senses, examples, forms, origins and per-sense sources, browse by letter, dataset download,
  Bangla interface with an English switch, "unreviewed" badge on drafts.
- First import: 69,583 draft entries from the English Wiktionary, Wikidata Lexemes and the Bengali
  Wiktionary.
- Importers for the English Wiktionary (`wiktionary-en`), Wikidata Lexemes (`wikidata-lexemes`) and
  the Bengali Wiktionary (`wiktionary-bn`): `shobdayon fetch <source>` and
  `shobdayon import <source> [--dry-run]`. Imported words are drafts with per-item citations;
  re-imports are idempotent and never overwrite human edits.
- Source records for the three sources, a dialect label (`dhakaiya-kutti`) and a style test that
  keeps invisible characters out of source files.
- Canonical data model for lexical entries (senses, forms, pronunciations, examples, relations,
  etymologies, images, citations, review metadata), defined in TypeBox and published as JSON Schema
  in `schema/`.
- Source registry format (`data/sources/sources.json`) with licence and redistribution metadata, and
  the first record, `shobdayon`.
- `shobdayon` command line tool: `validate` (normal and `--strict`, text or JSON report),
  `schema build` and `schema check`.
- Validation rules with stable finding codes, including Bengali Unicode checks (NFC, joiners,
  suspicious characters).
- Canonical serialisation of an entry.
- Test suite with Bengali fixtures.
- Documentation: README, architecture, data model, Unicode policy, data sources, licensing,
  contribution guidelines and release process outline.
- Licences: MIT for code (`LICENSE`), CC BY-SA 4.0 for data (`LICENSE-DATA.md`).
- GitHub Actions CI with a DCO sign-off check on pull requests.

### Fixed

- The browser no longer loads the site icons again on every page change (seen in Firefox).
