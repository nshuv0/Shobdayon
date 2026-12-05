# Data sources

Every source used in the data is registered in `data/sources/sources.json` with its licence,
attribution and redistribution facts. Raw downloads go in `sources/`, which is gitignored. Imports
write into the database (`data/shobdayon.db`), which is not in git either; the public gets the
data as a download.

## Imported sources (licences verified 2026-12-05)

| Source ID | What | Licence | Verified on |
|---|---|---|---|
| `wiktionary-en` | Bengali entries of the English Wiktionary, extracted by [wiktextract](https://github.com/tatuylonen/wiktextract) ([kaikki.org raw data](https://kaikki.org/dictionary/rawdata.html)) | CC BY-SA 4.0 (also GFDL) | Wiktionary:Copyrights |
| `wikidata-lexemes` | [Wikidata Lexemes](https://www.wikidata.org/wiki/Wikidata:Lexicographical_data) in Bengali (language Q9610) | CC0 | Wikidata:Copyright ("Lexeme … namespaces … CC0") |
| `wiktionary-bn` | [Bengali Wiktionary](https://bn.wiktionary.org/) (উইকিঅভিধান): hand-written and template pages | CC BY-SA 4.0 | the site footer |

Everything imported is a **draft** until a person reviews it. Each sense, form, pronunciation,
etymology and example cites its own page (`source`, `ref`, `url`), so one entry can safely combine
several sources.

### How a re-import behaves

```sh
bun run shobdayon fetch <source>              # download and keep only Bengali records (network)
bun run shobdayon import <source> --dry-run   # report what would change
bun run shobdayon import <source>
```

- The database's import tables remember which entry and item each source record became, so a
  re-run never creates duplicates and keeps IDs stable.
- An item is refreshed only if its entry is still a draft and nobody changed the item since the last
  import. Edited items, deleted items and reviewed entries are left alone and counted in the report.
- Nothing is ever deleted by an import. The report (`sources/<source>/import-report.json`) lists
  skipped records with a reason, plus notes for reviewers.

### What each source provides

**English Wiktionary.** English glosses (`glosses_en`), part of speech, usage labels from topics and
tags, quotations and usage examples (with their reference), IPA with region (`rarh`, `dhaka`),
an English etymology, noun case forms from the `bn-noun` template, and synonyms/antonyms.
Categories, audio file names and the romanization stay in `extensions`. Records whose part of
speech is not in Shobdayon's list (for example determiners or prepositions) are skipped and listed.

**Wikidata Lexemes.** Bengali sense glosses (`definition_bn`), English glosses where present,
inflected forms with grammatical case, and in `extensions`: linked concepts, translation senses,
transliterations (ISO 15919, ITRANS), pronunciation audio with its regional variety, and glosses
quoted from printed dictionaries (with the dictionary's Wikidata item). Audio files have their own
licences on Wikimedia Commons and are not copied yet.

**Bengali Wiktionary.** Bengali definitions from `অর্থ` sections and part-of-speech sections,
`ব্যুৎপত্তি` (Bengali etymology), `প্রয়োগ` (usage example), `উচ্চারণ` (phonetic respelling),
synonyms/antonyms, and dialect categories as labels (e.g. `dhakaiya-kutti`). Pages that only point
to a Wikidata Lexeme (`{{লে|L…}}`) are skipped, because the Wikidata import covers them. Pages
that cite a printed dictionary in `তথ্যসূত্র` are flagged for review.

### Mapping tables

The tables that turn source codes into Shobdayon values are in `src/import/maps.ts`: wiktextract
parts of speech and tags, the `bn-noun` template arguments, Wikidata lexical category and
grammatical feature QIDs, Bengali Wiktionary POS headings and dialect categories.

## Candidate sources (not imported)

Licence statements below are only what the original project spec says.

### Bangladesh National Corpus and BdLexicon

- <https://corpus.bangla.gov.bd/>, <https://corpus.bangla.gov.bd/docs/bd-lexicon>
- Licence: unknown.
- Status: Unverified, verify before import.

### ProjectShobdo

- <https://github.com/InanXR/ProjectShobdo>, <https://huggingface.co/datasets/inanxr/ProjectShobdo>
- Licence: the rights to the source dictionary and its redistribution still have to be
  investigated. The software or repository licence does not cover the dictionary content.
- Status: Unverified, verify before import.

### Bengali UKC Lexicon

- <https://bengali.ukc.datascientia.eu/>
- Licence: the project spec says CC BY-NC-SA, which is not compatible with Shobdayon's CC BY-SA
  data. It must not be imported into the public data.
- Status: Unverified, verify before import.

### BanglaKit VocabData

- <https://github.com/banglakit/vocab-data>
- Licence: unknown.
- Status: Unverified, verify before import.

## Rules for any import

- Each source gets its own importer, and every imported record keeps its source attribution.
- Original source data is never silently changed. Data that cannot be mapped is kept (for example
  in `extensions`) for manual review, not dropped.
- See [licensing.md](licensing.md) for which sources can enter the public release.
