# Licensing

## Code: MIT

All code is MIT licensed, with the copyright held by The Shobdayon contributors (2026). See
[`LICENSE`](../LICENSE).

## Data: CC BY-SA 4.0

The Shobdayon word data (the database and its downloads) is licensed CC BY-SA 4.0 (see
[`LICENSE-DATA.md`](../LICENSE-DATA.md)). In plain terms:

- Anyone may use the data, including for commercial purposes.
- You must credit Shobdayon.
- If you build derived data from it, you must share that derived data under the same licence
  (share-alike).

Legal code: <https://creativecommons.org/licenses/by-sa/4.0/legalcode>

## Per-image licences

Each image carries its own licence in its `license` field, because each image (for example each
Wikimedia Commons file) has its own. Images with a licence on the allow-list (`CC0-1.0`,
`CC-BY-4.0`, `CC-BY-SA-4.0`) are compatible with the public dataset. Other licences are added to the
list only after they are checked and written down here.

## Per-source licences

Each source's licence and redistribution terms are recorded in `data/sources/sources.json`: licence
name, SPDX identifier, attribution requirements, share-alike, commercial use and redistribution.
Sources fall into five categories that can be separated in releases: `original`, `community`,
`wiktionary`, `external` and `audio`. See [data-sources.md](data-sources.md) for the candidate
sources, all unverified.

## What can enter the public release

- A source can enter the public release only if its licence is compatible with CC BY-SA 4.0. For
  example, sources under a non-commercial (NC) licence, such as the Bengali UKC Lexicon, cannot.
- If a source's terms are unclear, it is excluded.

## What validation checks

Validation does not decide legal questions, but it flags what must be kept out of a public release:

- `restricted-source`: an entry cites a source whose `redistribution` is not `allowed`.
- `image-license`: an image's `spdx` is null or not on the allow-list.

Items with these findings are excluded from public release. Under `--strict` they fail the build.
