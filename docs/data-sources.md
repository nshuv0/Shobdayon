# Data sources

These are the candidate external sources named in the project spec (US-008). **None is in the source
registry.** `data/sources/sources.json` holds only `shobdayon`. A source is added to the registry
only after its licence is verified (planned for Milestone 2), and nothing is imported before that.

Licence statements below are only what the project spec says. Anything else is not yet known.
Raw downloads go in `sources/`, which is gitignored.

## 1. Bengali Wiktionary

- <https://bn.wiktionary.org/>
- <https://dumps.wikimedia.org/>
- <https://kaikki.org/dictionary/Bengali/>
- Licence: the project spec says content must keep its applicable CC BY-SA licensing and
  attribution.
- Status: Unverified, verify before import.

## 2. Bangladesh National Corpus and BdLexicon

- <https://corpus.bangla.gov.bd/>
- <https://corpus.bangla.gov.bd/docs/bd-lexicon>
- Licence: unknown.
- Status: Unverified, verify before import.

## 3. ProjectShobdo

- <https://github.com/InanXR/ProjectShobdo>
- <https://huggingface.co/datasets/inanxr/ProjectShobdo>
- Licence: the rights to the source dictionary and its redistribution still have to be
  investigated. Do not assume the software or repository licence covers the underlying dictionary
  content.
- Status: Unverified, verify before import.

## 4. Bengali UKC Lexicon

- <https://bengali.ukc.datascientia.eu/>
- Licence: the project spec says it is published under CC BY-NC-SA, and that its content must not be
  mixed into an unrestricted commercial-reuse dataset.
- Status: Unverified, verify before import.

## 5. BanglaKit VocabData

- <https://github.com/banglakit/vocab-data>
- Licence: unknown.
- Status: Unverified, verify before import.

## Rules for any import

- Each source gets its own importer, and every imported record keeps its source attribution.
- Original source data is never silently changed. Data that cannot be mapped is kept (for example
  in `extensions`) for manual review, not dropped.
- See [licensing.md](licensing.md) for which sources can enter the public release.
