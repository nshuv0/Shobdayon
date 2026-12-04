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

## Commands

```sh
bun install
bun run check                     # typecheck, lint, tests, schema check, validate --strict
bun test                          # tests only
bun run shobdayon validate [--strict] [--format text|json] [--data <dir>]
bun run shobdayon schema build    # regenerate schema/*.json after editing src/schema/
bun run shobdayon format [--check]
```

Exit codes: 0 ok, 1 findings / files to format / out-of-date schema, 2 usage or IO failure.

## Repository map

- `src/schema/`: TypeBox definitions (the data model), vocabularies, schema generation.
- `src/text/`: Unicode and Bengali text helpers, JSON pointer helper.
- `src/store/`: entry paths, file reading and decoding, canonical JSON form.
- `src/validation/`: schema validator, per-entry rules, cross-entry rules, report.
- `src/cli/`: the `shobdayon` command (thin layer: arguments, output, exit codes).
- `schema/`: generated JSON Schema files. Never edit them by hand.
- `data/`: entry files (`entries/<bucket>/bn-NNNNNN.json`), source registry, audio, images.
- `docs/`: public docs for contributors. `tests/`: unit, integration, fixtures.

## Coding style

- **Language:** TypeScript on Bun, strict mode. No `any`, no non-null assertions (`!`), no `@ts-ignore`. Data from outside enters as `unknown` and is narrowed by validation.
- **Formatting:** Biome. 4-space indent for code and config, line width 100. Run `bun run lint`. To fix formatting use `biome format --write src tests`. Entry JSON files are always 2-space (the canonical format) and are never formatted by Biome.
- **File layout,** top to bottom:
  1. imports
  2. exported types, then private types
  3. constants
  4. exported functions (the public API)
  5. private helper functions
  Similar functions sit next to each other.
- **Exception: schema definitions** (`src/schema/entry.ts`, `source.ts`) are ordered by dependency, because each definition uses those above it.
- **Regions:** `// #region Name` / `// #endregion` are fine for grouping in longer files (roughly 150+ lines). Use two or three at most per file; don't wrap a whole short file in regions.
- **Purity:** the validation core (`checkEntry`, `checkDataset`, `checkEntryFile`) is pure. No printing, no `process.exit`, and no filesystem access except through injected callbacks. Only `src/cli/` prints and picks exit codes.
- **Comments:** short and concise. Explain why, not what. Exported functions get a one- or two-line doc comment when the name alone isn't enough.
- **Unicode in source:** write invisible or combining characters as `\uXXXX` escapes, never literally. Tests build Bengali edge cases from escapes.
- **Errors:** IO and unexpected failures become `DatasetIOError` (CLI exit 2). Data problems are findings, and the finding codes in `src/validation/types.ts` are a closed list. Each code has its severity in `FINDING_SEVERITY` and is documented in `docs/contribution-guidelines.md`.
- **Tests:** `bun test`. Assert the code, the JSON pointer path and the severity, not just "some error". Tests never write to the real `schema/` or `data/`; use temp dirs (`tests/helpers/dataset.ts`).

## Data rules (short version; details in `docs/data-model.md`)

- Entry IDs: `bn:` plus six digits, or seven or more digits with no leading zero. IDs are never reused.
- Every item needs a citation, either its own or inherited from its sense or entry. Audio, images and etymologies need their own.
- Text is stored in Unicode NFC. ZWJ/ZWNJ are meaningful in Bengali and are never stripped. `extensions` hold original source data and are exempt from NFC.
- Only sources with a licence compatible with CC BY-SA 4.0 go into the public data. If the licence is unclear, the source is excluded.
