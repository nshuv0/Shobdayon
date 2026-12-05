# Contributing to Shobdayon

Thank you for helping. Shobdayon is an open, community-built Bangla dictionary, so careful,
traceable content matters more than speed.

## Before you start

- Read [`docs/contribution-guidelines.md`](docs/contribution-guidelines.md). It explains how to add
  an entry, the review statuses, and every validation rule.
- Never add fabricated content, content an AI assistant wrote, or content presented as sourced
  when it is not. Every definition, example and etymology must be traceable to its source. Your
  own original contributions are welcome: cite them as `shobdayon`.

## Sign your commits (DCO)

Every commit must be signed off to certify the
[Developer Certificate of Origin](https://developercertificate.org/):

```sh
git commit -s -m "Add entry bn:000042"
```

This adds a `Signed-off-by: Your Name <you@example.com>` line. CI checks pull requests for it and
fails if any commit lacks it.

## Licences for your contribution

- Data contributions (word data, including suggestions made through issues or the website, and
  files in `data/`) are licensed CC BY-SA 4.0.
- Code contributions are licensed MIT.

By signing off, you agree your work may be distributed under those licences.

## Before you open a pull request

```sh
bun install
bun run check
```

`bun run check` runs the type check, lint, tests, the schema up-to-date check and
`validate --strict`. It must pass.
