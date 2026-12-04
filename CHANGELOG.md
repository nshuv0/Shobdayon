# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Canonical data model for lexical entries (senses, forms, pronunciations, examples, relations,
  etymologies, images, citations, review metadata), defined in TypeBox and published as JSON Schema
  in `schema/`.
- Source registry format (`data/sources/sources.json`) with licence and redistribution metadata, and
  the first record, `shobdayon`.
- `shobdayon` command line tool: `validate` (normal and `--strict`, text or JSON report),
  `schema build`, `schema check` and `format [--check]`.
- Validation rules with stable finding codes, including Bengali Unicode checks (NFC, joiners,
  suspicious characters).
- One-file-per-entry storage layout with ID-to-path mapping and canonical serialisation.
- Test suite with Bengali fixtures.
- Documentation: README, architecture, data model, Unicode policy, data sources, licensing,
  contribution guidelines and release process outline.
- Licences: MIT for code (`LICENSE`), CC BY-SA 4.0 for data (`LICENSE-DATA.md`).
- GitHub Actions CI with a DCO sign-off check on pull requests.
