# Release process

**Planned, not yet implemented.** This outlines Milestone 5. Nothing here exists yet.

## Versioning

Dataset releases would have their own version number, separate from the code. The major schema
version would appear in the schema's path once its `$id` is chosen.

## Artifacts

Planned exports, generated from the master copy: JSONL, SQLite and CSV, plus the JSON Schema files.
The generated files go in `releases/`, which is gitignored.

## Licence partitions

Releases would be split by source category and licence, so that only content compatible with
CC BY-SA 4.0 enters the public release. Items flagged `restricted-source` or `image-license` are
excluded. See [licensing.md](licensing.md).

## Checks before a release

- `bun run check` passes.
- No unresolved licence questions for any included source.
