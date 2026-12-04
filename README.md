# Shobdayon (শব্দায়ন)

Shobdayon is an open, community-built Bangla dictionary project. Its heart is a public website where
anyone can look up a Bangla word and see everything about it: its meanings, origin, English meaning,
synonyms and antonyms, pronunciation, history and images where they exist. Later sections are
planned for regional dialects, old manuscripts and more.

Anyone can contribute: content through the website, and features through this repository. The full
word data is free to download. Nobody owns the data; it is shared under CC BY-SA 4.0, so anyone who
builds on it must share their version back under the same licence.

This repository holds everything: the data format, the data itself, the tools that check it and,
later, the website and its backend.

## Status

Milestone 1 (foundation) is built: the data format, the source registry, a validator, the
documentation and tests. There is no importer, website or backend yet, and `data/entries/` is
empty on purpose. Sample entries live only in `tests/fixtures/`. No real dictionary content has
been added.

## Quick start

Install [Bun](https://bun.sh) 1.3 or newer, then:

```sh
bun install
bun run check
```

`bun run check` runs the type check, lint, tests, the schema up-to-date check and
`validate --strict`.

Useful commands:

```sh
bun run shobdayon validate [--strict] [--format text|json] [--data <dir>]
bun run shobdayon schema build
bun run shobdayon schema check
bun run shobdayon format [--check] [--data <dir>]
```

Exit codes: 0 is OK. 1 means errors (or any warning under `--strict`), files that need formatting
(`format --check`), files `format` skipped, or out-of-date schema files (`schema check`). 2 means a
usage or IO failure, or an internal error.

## Repository map

| Path | What it holds |
|---|---|
| `data/entries/` | One JSON file per entry (empty for now) |
| `data/sources/sources.json` | The source registry |
| `data/audio/`, `data/images/` | Media files referenced by entries |
| `schema/` | Generated JSON Schema files; do not edit by hand |
| `sources/` | Raw third-party downloads; gitignored |
| `src/` | The TypeScript code: `schema`, `text`, `store`, `validation`, `cli` |
| `tests/` | Unit and integration tests, and Bengali fixtures |
| `docs/` | Project documentation (listed below) |

## Documentation

- [Architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [Bengali Unicode policy](docs/unicode.md)
- [Data sources](docs/data-sources.md)
- [Licensing](docs/licensing.md)
- [Contribution guidelines](docs/contribution-guidelines.md)
- [Release process (planned)](docs/release-process.md)

## Licences

- Code: MIT, see [`LICENSE`](LICENSE).
- Data in `data/`: CC BY-SA 4.0, see [`LICENSE-DATA.md`](LICENSE-DATA.md). Individual images carry
  their own licences, and each source's licence is recorded in `data/sources/sources.json`.

Copyright holder: The Shobdayon contributors. To contribute, read [`CONTRIBUTING.md`](CONTRIBUTING.md).
