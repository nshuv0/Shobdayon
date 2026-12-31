# Data model

This describes one entry: the shape the database's tables are read into, the shape the validator
checks, and one line of the download (`shobdayon-entries.jsonl`). The authoritative definition is
the JSON Schema in `schema/lexical-entry.schema.json`, generated from `src/schema/`. How entries are
stored in SQLite is described in [architecture.md](architecture.md#database).

Conventions:

- Field names use `snake_case`.
- **Required and nullable:** a field written `string | null` must be present; use `null` when
  unknown.
- **Optional:** a field marked optional may be absent. Nothing is filled with placeholder values.
- Every array field listed here is required and may be empty.
- Non-null strings must not be blank or whitespace-only.
- Every object rejects unknown fields, except the values inside `extensions`.

## IDs

- Entry ID: `bn:` plus a number written as exactly six digits (`bn:000001` to `bn:999999`), or as
  seven or more digits with no leading zero (`bn:1000000`). So `bn:0000001` is invalid: every number
  has one spelling. The same rule applies to the entry part of every child ID. IDs never encode
  spelling and are never reused or renumbered.
- Child IDs are scoped under their parent and never reused once published:
  - sense `bn:000001:s1`
  - form `bn:000001:f1`
  - pronunciation `bn:000001:p1`
  - etymology `bn:000001:y1`
  - example `bn:000001:s1:e1`
  - image `bn:000001:s1:i1`
- On the website an entry's address uses `-` for `:`: `bn:000001` is `/word/bn-000001/`.
- A new entry takes the next number after the highest existing one; the database's primary keys
  make a collision impossible.
- If a sense is deleted, its number is not reused. The validator cannot check this across history;
  it is a policy.

## Entry

| Field | Type | Notes |
|---|---|---|
| `$schema` | string, optional | Path to the schema, for editor autocompletion. Ignored by validation and not stored. |
| `id` | string | See above |
| `lemma` | string | Bengali headword, NFC |
| `language` | `"bn"` | |
| `homograph` | integer >= 1, optional | Separates genuinely different words with the same spelling. Suppresses the `duplicate-lemma` warning when all same-lemma entries have distinct values. |
| `senses` | Sense[] | May be empty only while `review.status` is `draft` |
| `forms` | Form[] | |
| `pronunciations` | Pronunciation[] | |
| `etymologies` | Etymology[] | |
| `sources` | Citation[] | Entry-level provenance, inherited by children that have none |
| `review` | Review | |
| `extensions` | object, optional | `{ "<source-id>": <any JSON> }`; see below |
| `editorial_note` | string, optional | Free text for reviewers; not shown publicly and not in the download |

### `extensions`

Source-specific data that does not fit the model, kept for review. Keys must be registered source
IDs. Text inside the values is exempt from the Unicode rules.

The database stores them as JSON text and keeps them as JSON values, not as raw bytes (a
`JSON.parse` then `JSON.stringify` round-trip):

- It never applies NFC inside `extensions` and keeps the original key order, except that
  JavaScript puts integer-like keys (such as `"10"` and `"2"`) first, in ascending numeric order.
- Number spelling is normalised, for example `1.0` becomes `1` and `1e2` becomes `100`. The value
  does not change.
- Spacing and string escapes may change.
- A number that cannot be represented exactly (for example `12345678901234567890` or `1e400`) is
  rejected as a `json-parse` error when a download is loaded. Store such numbers as strings.

## Sense

| Field | Type | Notes |
|---|---|---|
| `id` | string | `<entry-id>:s<n>` |
| `part_of_speech` | enum | See the table below |
| `definition_bn` | string or null | Bengali definition |
| `definition_en` | string or null | English definition |
| `glosses_en` | string[] | Short English equivalents |
| `labels` | string[] | Usage labels; unknown labels warn |
| `examples` | Example[] | |
| `relations` | Relation[] | |
| `images` | Image[] | Illustrations of this specific meaning |
| `usage` | Usage, optional | |
| `sources` | Citation[] | |

A sense must carry meaning: at least one of `definition_bn` or `definition_en` is non-blank, or
`glosses_en` is non-empty.

Part of speech lives on the sense, because one lemma can have, say, noun and adjective senses. The
entry-level part-of-speech list is **derived**: the distinct values of its senses in order of first
appearance. It is computed by consumers and exports and is never stored, so it cannot disagree with
the senses.

### Image

| Field | Type | Notes |
|---|---|---|
| `id` | string | `<sense-id>:i<n>` |
| `file` | string | Path relative to `data/images/`; ends in `.jpg`, `.jpeg`, `.png` or `.webp`; no `..`, not absolute |
| `caption_bn` | string or null | |
| `author` | string or null | Creator as stated by the origin; null only if the origin states none |
| `license` | `{ name, spdx, url }` | `spdx` and `url` may be null. Per image, since each image has its own licence |
| `original_url` | URI or null | Where the file was obtained |
| `sources` | Citation[] | Must be non-empty; images do not inherit |

## Example

| Field | Type | Notes |
|---|---|---|
| `id` | string | `<sense-id>:e<n>` |
| `text_bn` | string | |
| `translation_en` | string or null | |
| `origin` | `original`, `quoted` or `adapted` | |
| `usage` | Usage, optional | May name a form with `form_id` |
| `sources` | Citation[] | `quoted` and `adapted` need a citation, on the example itself, to a source other than `shobdayon` whose `redistribution` is `allowed` |

## Form

| Field | Type | Notes |
|---|---|---|
| `id` | string | `<entry-id>:f<n>` |
| `text` | string | |
| `type` | `inflection`, `spelling_variant`, `alternative`, `construction`, `abbreviation` or `historical` | `construction` is a phrase or grammatical pattern, for example a way to say "not" |
| `features` | string[] | Grammatical slugs: lowercase letters and digits joined by single hyphens, for example `locative` or `first-person` |
| `usage` | Usage, optional | May name a meaning with `sense_id` and hold an `example_bn` |
| `sources` | Citation[] | |

## Pronunciation

| Field | Type | Notes |
|---|---|---|
| `id` | string | `<entry-id>:p<n>` |
| `ipa` | string or null | |
| `phonetic_bn` | string or null | Human-readable respelling |
| `region` | string or null | Free-form slug, for example `standard` or `dhaka` |
| `audio` | Audio or null | |
| `usage` | Usage, optional | May name a meaning with `sense_id` and a form with `form_id` |
| `sources` | Citation[] | |

At least one of `ipa`, `phonetic_bn` or `audio` must be present.

Audio is `{ file, contributor, sources }`. `file` is relative to `data/audio/`, ends in `.opus` or
`.ogg`, has no `..` and is not absolute. The validator checks the file exists. `contributor` is a
string or null. `sources` must be non-empty.

Files uploaded on the website are named `<ab>/<hash>.<ext>` (see [architecture](architecture.md)).
Their image has the CC BY-SA 4.0 licence, the uploader as `author` and a citation to `shobdayon`;
their audio has the uploader as `contributor` and the same citation.

## Etymology

`{ id, text_bn, text_en, sources }`: `text_bn` and `text_en` are string or null, at least one must be
set, and the etymology's own `sources` must be non-empty: etymologies do not inherit the entry's
citation. Etymologies must never be invented.

## Relation

| Field | Type | Notes |
|---|---|---|
| `type` | `synonym`, `antonym`, `related`, `expression`, `derived_from` or `derived_term` | |
| `target` | `{ entry, sense? }` or `{ lemma }` | A resolved target, or an unresolved lemma kept for later |
| `usage` | Usage, optional | May hold an `example_bn` |
| `sources` | Citation[] | |

Relations have no ID. They are identified by source sense, type and target.

## Usage

Where and how something is said. Optional on senses, examples, forms, pronunciations and relations,
and about that one item: একটা and একটি can each have their own. A missing field claims nothing.

| Field | Type | Notes |
|---|---|---|
| `area` | string, optional | A place in the contributor's words, up to 100 characters. It records where something was said, not that a whole region says it |
| `register` | `colloquial`, `formal`, `informal`, `literary`, `slang` or `archaic`, optional | |
| `evidence` | `personal`, `heard` or `published`, optional | How the contributor knows. `published` needs a citation, on the item itself, to a source other than `shobdayon` whose `redistribution` is `allowed` |
| `example_bn` | string, optional | One sentence, up to 500 characters. Forms and relations only |
| `sense_id` | string, optional | The meaning of this word it applies to. Forms and pronunciations only |
| `form_id` | string, optional | The form of this word it applies to. Examples and pronunciations only |

At least one field must be set. A meaning or form that a usage names cannot be removed until the
usage is changed. A pronunciation's `region` is a code from the managed list; `area` is free text.

## Citation and Review

Citation: `{ source, ref?, url?, note? }`. `source` must be a registered source ID. `ref` is the
source's own identifier; `url` is a URI.

Review: `{ status, reviewed_by?, reviewed_at?, note? }`. `status` is `draft`, `review`, `approved`
or `rejected`. `reviewed_at` is an RFC 3339 date-time. Passing validation never means the content is
linguistically correct.

## Provenance inheritance

Every sense, example, relation, form and pronunciation needs an effective citation. It is found by
walking up to the nearest ancestor with a non-empty `sources`:

- example, then its sense, then the entry
- relation, then its sense, then the entry
- sense, form or pronunciation, then the entry

No effective citation gives a `missing-provenance` error. Original Shobdayon content cites
`{ "source": "shobdayon" }`.

Exceptions to inheritance:

- **Audio** needs its own non-empty `audio.sources`. It does not count as provenance for its
  pronunciation's text fields.
- **Images** need their own non-empty `sources` and licence fields.
- **Etymologies** need their own non-empty `sources` (owner decision 2026-12-05).
- **`quoted` and `adapted` examples** need the non-`shobdayon` citation on the example itself.

## Controlled vocabularies

Defined in `src/schema/vocab.ts`. Part of speech is a schema enum:

| Value | Bengali term |
|---|---|
| `noun` | বিশেষ্য |
| `proper_noun` | |
| `pronoun` | সর্বনাম |
| `adjective` | বিশেষণ |
| `verb` | ক্রিয়া |
| `adverb` | ক্রিয়াবিশেষণ |
| `postposition` | অনুসর্গ |
| `conjunction` | সংযোজক অব্যয় |
| `interjection` | আবেগসূচক অব্যয় |
| `particle` | |
| `indeclinable` | অব্যয় (for sources that do not subdivide it) |
| `numeral` | |
| `classifier` | |
| `prefix` | |
| `suffix` | |
| `phrase` | |
| `abbreviation` | |

Usage labels are not enforced by the schema, so the list can grow; an unknown label gives an
`unknown-label` warning. The current list:

- Register: `formal`, `informal`, `colloquial`, `literary`, `archaic`, `obsolete`, `slang`,
  `vulgar`, `offensive`, `honorific`
- Style: `sadhu`, `chalit`
- Figurative: `figurative`
- Domain: `anatomy`, `law`, `medicine`, `religion`, `science`, `music`, `botany`, `zoology`,
  `food`, `emotion`

Image licence allow-list (`COMPATIBLE_IMAGE_LICENSES`): `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`.
Other licences are added only after they are checked and documented in
[licensing.md](licensing.md). An image whose `spdx` is null or not on the list gets an
`image-license` warning.

## Source registry

Sources come from two places. The registry file (below) holds the ones licence review happens for in
git, including everything imported. Maintainers can add others, such as books and dictionaries to
cite, on the website: those live only in the database, have the category `external`, and one of a
fixed set of licences (all rights reserved, public domain, CC0, CC BY, CC BY-SA). Any source can
be cited for a fact, such as an origin; text is quoted or adapted only from one whose licence
allows reuse. `export` writes both kinds to `sources.json`, and `load` reads that file beside the
dump.

`data/sources/sources.json` is an array of source records, validated by
`schema/source.schema.json`: `id` (kebab-case, unique), `name`, `url`, `publisher`, `license`
(`name`, `spdx`, `url`), `attribution_required`, `attribution_text`, `share_alike`,
`commercial_use` and `redistribution` (`allowed`, `prohibited` or `unclear`), `category`
(`original`, `community`, `wiktionary`, `external` or `audio`), `accessed_at`, `importer` and
`notes`. The registry currently holds only `shobdayon`.

## Example entry (illustrative, unverified)

This is an illustration of the format only. The definitions were not checked by a linguist and must
not be copied into `data/`.

```json
{
  "$schema": "../../../schema/lexical-entry.schema.json",
  "id": "bn:000001",
  "lemma": "মাথা",
  "language": "bn",
  "senses": [
    {
      "id": "bn:000001:s1",
      "part_of_speech": "noun",
      "definition_bn": "দেহের যে অংশে মস্তিষ্ক, চোখ, কান, নাক ও মুখ থাকে।",
      "definition_en": null,
      "glosses_en": ["head"],
      "labels": ["anatomy"],
      "examples": [],
      "relations": [],
      "images": [],
      "sources": []
    }
  ],
  "forms": [],
  "pronunciations": [],
  "etymologies": [],
  "sources": [{ "source": "shobdayon" }],
  "review": { "status": "draft" }
}
```
