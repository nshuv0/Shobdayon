# Working on the code

How to run Shobdayon on your own computer. To run it on a server, see
[deployment.md](deployment.md).

## First run

Install [Bun](https://bun.sh) 1.3 or newer. Then, in the project folder:

```sh
bun install
cd web && bun install && cd ..
bun run shobdayon user create <username> <email> --role superadmin   # creates the database
bun run shobdayon validate                                           # register the built-in sources
bun run shobdayon text import locales                                # the interface text
bun run web:dev                                                      # http://localhost:4321
```

The site works now, but has no words yet.

## Getting the words

Build a local database in one of two ways:

```sh
bun run shobdayon load shobdayon-entries.jsonl   # the file from the download page (fast)
```

or fetch the sources and run the three importers (see [data-sources.md](data-sources.md)).

The [download page](https://shobdayon.nshuvo.dev/download/) has the file (about 130 MB). The
importers also download large files.

## Website

```sh
bun run web:build        # server build in web/dist/
bun run web:start        # serves http://localhost:4321 from data/shobdayon.db
bun run web:dev          # local development server
bun run shobdayon export # refresh the download files the site serves
```

## Checks

```sh
bun run check
```

It runs the type check, lint, tests and the schema up-to-date check, the same as CI.

## Settings

Settings live in `config/`, like `appsettings.json` in .NET: `config/settings.json`, then
`config/settings.<Environment>.json` on top, where the environment is `SHOBDAYON_ENV` (default
`Development`; the Docker image uses `Production`). Every settings file is kept out of git, because
they can hold passwords. Copy `config/settings.example.json` to start; the keys are explained in
[architecture.md](architecture.md#settings). A typo or a wrong value stops the site and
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

## Local email with Mailpit

Run Mailpit in Docker and the website on the host. Leave `mail.smtpUrl` and `site.domain` null
in development. The default SMTP destination is `127.0.0.1:1025`.

```sh
docker compose -f compose.local.yaml up -d
bun run web:dev
```

Register with a test address at [the local site](http://localhost:4321/register/), then open
[Mailpit](http://127.0.0.1:8025/) to follow the verification link. Test password reset at
`/forgot/` the same way. Mailpit captures messages locally. Both ports are bound to loopback.
Stop it with `docker compose -f compose.local.yaml down`. The inbox is temporary.

## Commands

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
| `Dockerfile`, `compose.yaml` | Deployment with Docker |
| `compose.local.yaml` | Mailpit, for development |
| `tests/` | Unit and integration tests, and Bengali fixtures |
| `docs/` | Project documentation |
