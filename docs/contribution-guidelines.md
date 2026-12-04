# Contribution guidelines

Read [`CONTRIBUTING.md`](../CONTRIBUTING.md) first for DCO sign-off and licences.

## Principles

- **No invented content.** Every definition, example, etymology, citation and licence must be real
  and traceable. If you do not know it, leave it out (`null`, an empty array, or absent).
- **AI-generated text is never verified content.** Text drafted by an AI assistant is not curated
  content and must not enter the dataset, even as a draft.
- **Validation is not linguistic review.** Passing `validate` means the file is well formed and
  traceable, not that it is correct.
- Do not copy from an external source unless it is registered in `data/sources/sources.json` with a
  verified licence. Currently only `shobdayon` is registered.

## Adding an entry today

1. **Pick the next ID.** Find the highest entry number in `data/entries/` and add one, for example
   `bn:000001`. IDs are never reused.
2. **Create the file at the path derived from the ID**, for example
   `data/entries/000/bn-000001.json`. The bucket is the number divided by 1000 (rounded down),
   padded to three digits. See [data-model.md](data-model.md).
3. **Add the `$schema` line** at the top so your editor can autocomplete, for example
   `"$schema": "../../../schema/lexical-entry.schema.json"` for a file two folders below `data/`.
4. **Fill in the entry** following [data-model.md](data-model.md). Child IDs start with the entry ID
   (`bn:000001:s1`). Every array field must be present, even if empty.
5. **Cite sources.** Add `"sources": [{ "source": "shobdayon" }]` for your own original content.
   Quoted or adapted examples need a citation, on the example itself, to a registered source other
   than `shobdayon`.
6. **Format.** `bun run shobdayon format` rewrites files into canonical form. Use `--check` to only
   report.
7. **Validate.** `bun run shobdayon validate --strict`.
8. Run `bun run check`, sign off your commit (`git commit -s`) and open a pull request.

## Commands

```sh
bun run shobdayon validate [--strict] [--format text|json] [--data <dir>]
bun run shobdayon format [--check] [--data <dir>]
bun run shobdayon schema build
bun run shobdayon schema check
```

Exit codes: 0 is OK. 1 means errors (or any warning under `--strict`), files that need formatting
(`format --check`), files `format` skipped, or out-of-date schema files (`schema check`). Warnings
alone exit 0. 2 means a usage or IO failure, or an internal error.

`format` never touches a file that cannot be decoded, does not match the schema, or sits at a path
that is not an entry path. It lists those as skipped and exits 1; fix them with `validate`'s help.

## Duplicate keys and exact numbers

If a JSON file repeats a key in the same object, `validate` reports a `json-parse` error naming the
key and its JSON pointer, and `format` will not touch the file. The same applies to a number that
cannot be represented exactly, such as `12345678901234567890`: store it as a string.

## Regular files only

Every path under `data/entries/` must be a regular file. A symlink (even one pointing at a valid
entry), a broken symlink or any other special file is reported as `file-path-mismatch` ("not a
regular file"), and `format` skips it untouched.

## Review statuses

`review.status` is one of:

- `draft`: work in progress. A draft may have no senses.
- `review`: ready for a reviewer.
- `approved`: accepted. Record `reviewed_by` and `reviewed_at`.
- `rejected`: not accepted. Record `reviewed_by` and `reviewed_at`.

## Validation rules

Every finding has a code, a severity, the file, a JSON pointer and a message. `--strict` turns
warnings into errors. The source registry is checked too: schema, duplicate source IDs, and that
`shobdayon` is present.

### Errors

| Code | Rule |
|---|---|
| `json-parse` | The file is not valid UTF-8 JSON, repeats a key in one object, or has a number that cannot be represented exactly |
| `schema` | A schema violation (one finding per problem, with a JSON pointer) |
| `file-path-mismatch` | The file path does not match its ID, a stray non-entry file is under `data/entries/`, or a path there is not a regular file (symlink, special file) |
| `duplicate-id` | An entry or child ID appears more than once in the dataset |
| `child-id-scope` | A child ID is not prefixed by its parent's ID |
| `unknown-source` | A citation or `extensions` key names an unregistered source |
| `missing-provenance` | An item has no effective citation |
| `empty-meaning` | A sense has no definition and no glosses |
| `no-senses` | A non-draft entry has no senses |
| `example-citation` | A `quoted` or `adapted` example has no non-`shobdayon` citation of its own |
| `relation-target` | The target entry or sense does not exist, or the sense is not in the target entry |
| `relation-self` | A relation targets its own sense |
| `audio-missing` | The audio file is not found under `data/audio/` |
| `audio-path` | The audio path is absolute, has `..`, or has the wrong extension |
| `image-missing` | The image file is not found under `data/images/` |
| `image-path` | The image path is absolute, has `..`, or has the wrong extension |
| `unicode-invalid` | An unpaired surrogate, U+FFFD or a control character |
| `not-nfc` | A text field is not in NFC |

### Warnings

| Code | Rule |
|---|---|
| `duplicate-lemma` | The same lemma is on several entries without distinct `homograph` values |
| `possible-duplicate` | Different lemmas have equal comparison keys (see [unicode.md](unicode.md)) |
| `unicode-suspicious` | Zero-width or soft-hyphen characters, stray joiners, edge or repeated whitespace |
| `lemma-script` | The lemma has no Bengali character |
| `unresolved-relation` | A relation target is given as `{ lemma }` |
| `restricted-source` | Cites a source whose `redistribution` is not `allowed`; excluded from public release |
| `image-license` | An image's `spdx` is null or not on the allow-list; excluded from public release |
| `review-incomplete` | `approved` or `rejected` without `reviewed_by` or `reviewed_at` |
| `unknown-label` | A sense label is not in the controlled list |
| `not-canonical-format` | The file differs from what `format` would write |
