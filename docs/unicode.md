# Bengali Unicode policy

Bengali text can be written with several code point sequences that look the same. Shobdayon picks
one stored form and checks for it, so the same word is always the same string.

## Storage form: NFC

- Canonical stored text is Unicode NFC.
- The validator reports text that is not NFC as an error (`not-nfc`). Importers normalise the text
  they write to NFC; nothing else rewrites stored text.
- The rules apply to every string in an entry **except** the values inside `extensions` (original
  source text, kept as it came) and the `$schema` path. IDs, enum values and source IDs are
  covered by their schema patterns instead.

## Facts the tests pin down

| Character | Code point | NFC behaviour |
|---|---|---|
| য় | U+09DF | A composition exclusion. Its NFC form is the two-code-point sequence য U+09AF + nukta U+09BC. The single code point is "not NFC". |
| ড় | U+09DC | Same: ড U+09A1 + nukta U+09BC is NFC. |
| ঢ় | U+09DD | Same: ঢ U+09A2 + nukta U+09BC is NFC. |
| ো | U+09CB | A canonical composition. NFC is the single code point; the sequence U+09C7 + U+09BE is "not NFC". |
| ৌ | U+09CC | Same: NFC is the single code point; the sequence U+09C7 + U+09D7 is "not NFC". |
| ৎ | U+09CE | Khanda ta. It is **not** equivalent to ত U+09A4 + hasanta U+09CD + ZWJ U+200D. The two stay different strings; there is no "looks the same" normalisation. |
| ZWJ | U+200D | Meaningful in Bengali, for example র‍্যাব is র U+09B0 + ZWJ U+200D + hasanta U+09CD + য U+09AF + and so on. Never stripped. |
| ZWNJ | U+200C | Meaningful in Bengali. Never stripped. |

## Errors

- Unpaired surrogates, U+FFFD (the replacement character), and C0 or C1 control characters
  (`unicode-invalid`).
- Text that is not NFC (`not-nfc`).
- Line feed is allowed only in `editorial_note` and `note` fields. All lexical text fields are
  single-line.

## Warnings (`unicode-suspicious` and others)

- ZWJ or ZWNJ with no Bengali-block character next to it.
- Zero-width space U+200B, byte order mark U+FEFF, soft hyphen U+00AD.
- Leading or trailing whitespace, and repeated internal spaces. A blank line (`\n\n`) in a note is a
  paragraph break, not repeated spaces.
- A lemma with no character in the Bengali block U+0980 to U+09FF (`lemma-script`).

`--strict` turns warnings into errors.

## Possible duplicates

To spot words that differ only by invisible characters, the validator compares a key: the text in
NFC with ZWJ, ZWNJ and ZWSP removed and whitespace collapsed. Entries whose lemmas have equal keys
but are not identical get a `possible-duplicate` warning (identical lemmas are covered by
`duplicate-lemma`). The key is never used for storage.

## Download files

The download (`shobdayon-entries.jsonl`) is UTF-8 with no byte order mark: one entry per line, LF
line endings and a trailing newline. `shobdayon export` writes this form.
