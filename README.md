# Shobdayon (শব্দায়ন)

Shobdayon is an open, community-built Bangla dictionary project. Its heart is a public website where
anyone can look up a Bangla word and see everything about it: its meanings, origin, English meaning,
synonyms and antonyms, pronunciation, history and images where they exist. Later sections are
planned for regional dialects, old manuscripts and more.

Anyone can contribute: content through the website, and features through this repository. The full
word data is free to download. Nobody owns the data; it is shared under CC BY-SA 4.0, so anyone who
builds on it must share their version back under the same licence.

This repository holds the code: the data format, the tools that import and check the words, and
the website. The words themselves live in a SQLite database on the server and are published as a
download, because they are far too large for git.

## Status

- **Milestone 1 (foundation):** the data format, source registry, validator, documentation and tests.
- **Milestone 2 (importers):** words imported from the English Wiktionary, Wikidata Lexemes and the
  Bengali Wiktionary as reviewable drafts, each item citing its source page. See
  [docs/data-sources.md](docs/data-sources.md).
- **Website v1 (read-only):** search in Bangla or English, word pages, browse by letter, dataset
  download. Astro in `web/`, rendered by a Bun server on each request; Bangla interface with an
  English switch.
- **SQLite:** the database (`data/shobdayon.db`) is the master copy of the words, accessed through
  Drizzle ORM (`src/db/schema.ts`, migrations in `drizzle/`).
- **Accounts (backend phase 1):** registration with email verification, sign-in, password reset,
  five roles (contributor, trusted contributor, maintainer, admin, super admin) and an admin portal
  with user management and an audit log.
- **Editing (backend phase 2):** a word editor, proposals reviewed by maintainers from one queue
  (with comments), a public history of every word with comparison and revert, contributor
  profiles, and account deletion.
- **Pictures and recordings:** contributors add a picture to a meaning or a recording to a
  pronunciation from the word editor. Uploads are always the uploader's own work under CC BY-SA 4.0,
  are checked by content (JPEG, PNG, WebP; Ogg Opus), lose their location and camera data, and go
  through the same review as the text. Unreviewed files are visible only to their uploader and
  maintainers.
- **Sources and word lists (backend phase 3):** maintainers add books, dictionaries and websites
  to cite, and add, rename or retire usage labels and regions, in the admin portal.
- **Reports and suggestions:** a public list at `/reports/` of word corrections, site issues, missing words and suggestions.
  Anyone can add one; a visitor's report appears after a maintainer approves it.

## Getting the data

Build a local database in one of two ways:

```sh
bun run shobdayon load shobdayon-entries.jsonl   # from the site's download (fast)
```

or fetch the sources and run the three importers (see [docs/data-sources.md](docs/data-sources.md)).

## Website

```sh
cd web && bun install && cd ..
bun run web:build        # server build in web/dist/
bun run web:start        # serves http://localhost:4321 from data/shobdayon.db
bun run web:dev          # local development server
bun run shobdayon export # refresh the download files the site serves
bun run shobdayon text import locales   # once, on a new database: the interface text
```

## Settings

Settings live in `config/`, like `appsettings.json` in .NET: `config/settings.json`, then
`config/settings.<Environment>.json` on top, where the environment is `SHOBDAYON_ENV` (default
`Development`; the Docker image uses `Production`). Every settings file is kept out of git, because
they can hold passwords. Copy `config/settings.example.json` to start; the keys are explained in
[docs/architecture.md](docs/architecture.md#settings). A typo or a wrong value stops the site and
the CLI with the file and key named.

## Interface text

The site's text (menus, buttons, messages, emails) lives in the database, in Bangla and English.
Maintainers and above change it on the website at `/admin/text/`, and the change shows at once.
`locales/bn.json` and `locales/en.json` are the copy in git: a new database is filled from them, and
they are updated by exporting from the site (`/admin/text/`, or `shobdayon text export locales`).
An import makes the database match the files exactly.

## Accounts

Anyone can register on the site. Verify your email before signing in. Request a new link at
`/verify/` if the first one expires. Create the first super admin from the command line (it asks for
the password; `SHOBDAYON_PASSWORD` can supply it in scripts):

```sh
bun run shobdayon user create <username> <email> --role superadmin
bun run shobdayon user role <username> <role>   # emergency role change
```

### Local email with Mailpit

Run Mailpit in Docker and the website on the host. Leave `mail.smtpUrl` and `site.domain` null
in development. The default SMTP destination is `127.0.0.1:1025`.

```sh
docker compose up -d mailpit
bun run web:dev
```

Register with a test address at [the local site](http://localhost:4321/register/), then open
[Mailpit](http://127.0.0.1:8025/) to follow the verification link. Test password reset at
`/forgot/` the same way. Mailpit captures messages locally. Both ports are bound to loopback.
Stop it with `docker compose stop mailpit`. The inbox is temporary.

### Production email with Resend

[Verify a sending domain and create a sending key](https://resend.com/docs/send-with-smtp).
In `config/settings.Production.json`, set the public hostname and a sender on the verified domain.
For example, merge these keys into your existing settings.

```json
{
  "site": { "domain": "dict.example.org" },
  "mail": { "smtpUrl": null, "from": "Shobdayon <no-reply@example.org>" }
}
```

Set these values in the repository's untracked `.env` on the server, replacing both examples.

```dotenv
SHOBDAYON_DOMAIN=dict.example.org
RESEND_API_KEY=replace_with_your_sending_key
```

Compose passes the key to the web container at runtime. After rotating it, run
`docker compose up -d --force-recreate web`. Outside Docker set `SHOBDAYON_ENV=Production`
and `RESEND_API_KEY` in the server process environment. Allow outbound TCP port 465.
An explicit `mail.smtpUrl` overrides both defaults. No account links are printed to the log.

## Encryption keys

Emails, password hashes, IP addresses and the audit log's account details are encrypted in the
database. The server needs the key in `SHOBDAYON_DATA_KEYS`; Production does not start without it.
Development needs no setup: it uses a public key that protects nothing.

Create a key:

```sh
openssl rand -base64 32
```

Add it to the untracked `.env` on the server with a short ID of your choice (a-z and 0-9).

```dotenv
SHOBDAYON_DATA_KEYS=k1:replace_with_the_generated_key
```

**Keep a copy of the key somewhere safe, away from the database backups.** If it is lost, emails and
passwords cannot be recovered and nobody can sign in. A backup can be read only with the key that was
in use when it was made.

To change the key, generate a new one and put it first, with the old one after it:

```dotenv
SHOBDAYON_DATA_KEYS=k2:the_new_key,k1:the_old_key
```

1. Run `docker compose up -d --force-recreate web` straight away. The site encrypts everything with
   the first key before it starts. Either every value changes or none does.
2. Run `docker compose run --rm web bun run shobdayon user rekey`. It says which key is in use.
3. Remove the old key from `.env` and run the first command again. Keep the old key for as long as
   you keep backups made with it.

If the data needs a key that is not listed, the site does not start and names the missing ID.

An existing database is encrypted the first time the new version starts. Copy it before upgrading,
because older versions cannot read it afterwards. That copy and any older `data/shobdayon.db.backup-*`
files still hold readable emails, so delete them once sign-in works.

## Application logs

The server writes one JSON object per line in `data/logs/` under the configured data directory.
It keeps 14 UTC days of logs. Set `SHOBDAYON_LOG_LEVEL` to `info` (default), `warn` or `error`
and restart the process. For Docker, edit `.env` and run `docker compose up -d web`.

```sh
tail -f "data/logs/shobdayon-$(date -u +%F).jsonl"
jq -c 'select(.level == "error")' data/logs/shobdayon-*.jsonl
```

Match events by `requestId` to trace a request through mail delivery. `mail.accepted` means
the SMTP server accepted the message. `mail.failed` includes the provider, purpose, duration
and available error codes. Logs use route patterns and omit query strings, cookies, recipient
addresses, message content and raw exception messages.

## Deploying with Docker

`compose.yaml` runs the site behind [Caddy](https://caddyserver.com/), which gets HTTPS
certificates automatically. On a server with Docker, point your domain's DNS at it, then:

```sh
git clone <repository> shobdayon && cd shobdayon
mkdir -p sources backups && sudo chown -R 1000:1000 data sources backups   # the container runs as uid 1000
# Settings, kept out of git: the domain and email
cp config/settings.example.json config/settings.Production.json   # then edit site.domain and mail
docker compose build
# Put the database in place: copy data/shobdayon.db over, or load a download:
docker compose run --rm web bun run shobdayon load data/shobdayon-entries.jsonl
docker compose run --rm web bun run shobdayon text import locales   # the interface text
docker compose run --rm web bun run shobdayon export      # the files /download/ serves
# Configure .env as described in Production email with Resend and Encryption keys first.
docker compose up -d
docker compose run --rm web bun run shobdayon user create <you> <your-email> --role superadmin
```

Everything the site keeps lives in `./data` on the host (database, exports, source registry,
media), so rebuilding or updating the image never touches it. The domain is built into the image,
so changing `site.domain` needs `docker compose up -d --build` (and the same domain in `.env` for
Caddy). Other settings need only `docker compose restart web`. Every `shobdayon` command runs the
same way, for example `docker compose run --rm web bun run shobdayon validate`. After an import,
run `export` again to refresh the downloads. To update the code: `git pull`, then
`docker compose up -d --build`.

## Backups

`shobdayon backup` saves a checked, compressed copy of the database as
`shobdayon-<UTC time>.db.gz`, and copies uploaded pictures and recordings that are not in the backup
folder yet. The site can keep running. The command keeps every copy from the last 24 hours, one a day
for 7 days and one a week for 4 weeks. Uploads stay in the backup folder even after they are deleted
from the site.

With Docker, the `backup` service does this once a day. Run it by hand before a risky change:

```sh
docker compose run --rm backup bun run shobdayon backup --output backups
docker compose ps backup       # "unhealthy": no new copy for 26 hours
docker compose logs backup     # why
```

If the server existed before this service, create its folder first:
`mkdir -p backups && sudo chown 1000:1000 backups`.

**Keep a second copy somewhere else.** A backup on the server's own disk is lost with it. Either set
`SHOBDAYON_BACKUP_DIR` in `.env` to a folder on another disk (writable by uid 1000), or copy the
folder from another computer every day, for example with cron (`you` must be able to read the folder,
which belongs to uid 1000):

```sh
rsync -a you@server:shobdayon/backups/ shobdayon-backups/
```

A backup does not hold `.env` or `config/`. Keep those separately, above all the
[encryption key](#encryption-keys): without it nobody can sign in to a restored site.

To restore, run these in the project folder as root (`sudo -s`):

```sh
docker compose stop web backup
mkdir data/replaced && mv data/shobdayon.db* data/replaced/   # all of them, also -wal and -shm
gunzip -c backups/shobdayon-<time>.db.gz > data/shobdayon.db
cp -Rn backups/images backups/audio data/                     # skip if there are no uploads
chown -R 1000:1000 data
docker compose up -d
```

Delete `data/replaced` once the site works. Outside Docker, the default folder is `data/backups/`,
and nothing runs the command for you.

## Quick start

Install [Bun](https://bun.sh) 1.3 or newer, then:

```sh
bun install
bun run check
```

`bun run check` runs the type check, lint, tests and the schema up-to-date check.

Useful commands:

```sh
bun run shobdayon validate [--strict] [--format text|json]
bun run shobdayon load <file.jsonl>
bun run shobdayon export [--output <dir>]
bun run shobdayon backup [--output <dir>]
bun run shobdayon media prune [--days <n>] [--dry-run]
bun run shobdayon schema build
bun run shobdayon schema check
```

Data commands take `--data <dir>` and `--db <file>` (defaults: `data.dir` and `data.db` from the
settings, else `data/` and `<data>/shobdayon.db`). `validate` reports errors and warnings; warnings on
imported drafts are work for reviewers.

Exit codes: 0 is OK. 1 means errors (or any warning under `--strict`), a refused or invalid `load`,
or out-of-date schema files (`schema check`). 2 means a usage or IO failure, or an internal error.

## Repository map

| Path | What it holds |
|---|---|
| `data/shobdayon.db` | The word database (gitignored; the master copy lives on the server) |
| `data/exports/` | The generated download files (gitignored) |
| `data/sources/sources.json` | The source registry |
| `data/audio/`, `data/images/` | Uploaded and imported media referenced by entries (not in the database; `backup` copies them too) |
| `schema/` | Generated JSON Schema files; do not edit by hand |
| `sources/` | Raw third-party downloads; gitignored |
| `src/` | The TypeScript code: `schema`, `text`, `db`, `store`, `validation`, `import`, `auth`, `edit`, `cli` |
| `web/` | The website |
| `Dockerfile`, `compose.yaml`, `Caddyfile` | Deployment with Docker |
| `tests/` | Unit and integration tests, and Bengali fixtures |
| `docs/` | Project documentation (listed below) |

## Documentation

- [Architecture](docs/architecture.md)
- [The website for Angular developers](docs/angular-developers.md)
- [Data model](docs/data-model.md)
- [Bengali Unicode policy](docs/unicode.md)
- [Data sources](docs/data-sources.md)
- [Licensing](docs/licensing.md)
- [Contribution guidelines](docs/contribution-guidelines.md)
- [Release process (planned)](docs/release-process.md)

## Licences

- Code: MIT, see [`LICENSE`](LICENSE).
- Word data (the database and its downloads): CC BY-SA 4.0, see
  [`LICENSE-DATA.md`](LICENSE-DATA.md). Individual images carry their own licences, and each
  source's licence is recorded in `data/sources/sources.json`.

Copyright holder: The Shobdayon contributors. To contribute, read [`CONTRIBUTING.md`](CONTRIBUTING.md).
