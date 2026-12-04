# Shobdayon JSON Schema

- `lexical-entry.schema.json` describes one lexical entry file.
- `source.schema.json` describes the source registry (`data/sources/sources.json`).

These files are **generated** from `src/schema/` by `bun run shobdayon schema build`. Do not edit
them by hand; change the TypeBox definitions in `src/schema/` and regenerate.

The schemas declare JSON Schema draft 2020-12. No `$id` is set yet; it will be added once the
project domain is chosen.
