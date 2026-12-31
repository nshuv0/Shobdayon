<p align="center">
  <img src="web/public/logos/matra.svg" width="112" alt="">
</p>

<h1 align="center">Shobdayon · শব্দায়ন</h1>

<p align="center">An open, community-built Bangla dictionary</p>

শব্দায়ন একটি উন্মুক্ত, সবার তৈরি বাংলা অভিধান। এখানে বাংলা শব্দের অর্থ, ইংরেজি অর্থ, উচ্চারণ, ব্যুৎপত্তি, সমার্থক ও বিপরীতার্থক শব্দ পাওয়া যায়। ভবিষ্যতে আঞ্চলিক ভাষা ও পুরোনো পুঁথির জন্য আলাদা অংশ আসবে।

নিবন্ধন করে ইমেইল যাচাই করলে যে কেউ শব্দ যোগ বা সংশোধন করতে পারেন। প্রতিটি তথ্যের উৎস দিন; একজন সম্পাদক পরিবর্তনটি দেখে প্রকাশ করবেন, আর প্রতিটি শব্দের পুরো ইতিহাস সবার জন্য খোলা। কোড দিয়ে সাহায্য করতে চাইলে GitHub-এ পুল রিকোয়েস্ট পাঠান।

---

Shobdayon is an open Bangla dictionary that anyone can use, correct and build on. Look up a word in
Bangla or English and see its meanings, English meaning, pronunciation, origin, synonyms and
antonyms, each with its source. Sections for regional dialects and old manuscripts are planned.

This repository holds the website and the tools that import and check the words. The words
themselves live in a database, not in git, because they are far too large.

**Status:** the website is online at <https://shobdayon.nshuvo.dev>. It has about 69,000 words,
imported from the English and Bengali Wiktionary and Wikidata. Most have not been checked by a
person, and are marked as unreviewed.

## Features

- Search in Bangla, in English, or by typing how a Bangla word sounds in Latin letters
- A word editor for everyone, with review by maintainers and a public history of every word
- Pictures and recordings, uploaded by contributors
- Public reports, corrections and word requests
- The full word data as a free download
- An interface in Bangla and English

## Quick start

You need [Bun](https://bun.sh) 1.3 or newer.

```sh
bun install
cd web && bun install && cd ..
bun run shobdayon user create <username> <email> --role superadmin   # creates the database
bun run shobdayon validate                                           # register the built-in sources
bun run shobdayon text import locales                                # the interface text
bun run web:dev                                                      # http://localhost:4321
```

[docs/development.md](docs/development.md) explains how to get the words and run the checks.

## Contributing

Corrections, new words, code and documentation are all welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md). Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT.md). Please report security problems privately, as
[SECURITY.md](SECURITY.md) explains.

## Documentation

| Guide | What it covers |
|---|---|
| [Development](docs/development.md) | Running the site and tools on your computer |
| [Deployment](docs/deployment.md) | Running a server: Docker, email, encryption keys, backups |
| [Architecture](docs/architecture.md) | How the parts fit together |
| [The website for Angular developers](docs/angular-developers.md) | Astro, explained through Angular |
| [Data model](docs/data-model.md) | What an entry holds |
| [Contribution guidelines](docs/contribution-guidelines.md) | Editing words, and every validation rule |
| [Data sources](docs/data-sources.md) | Where the words come from |
| [Bengali Unicode policy](docs/unicode.md) | How Bangla text is stored |
| [Licensing](docs/licensing.md) | Licences for code, data and images |
| [Release process (planned)](docs/release-process.md) | Future dataset releases |

## Licence

- **Code:** MIT, see [LICENSE](LICENSE).
- **Word data:** CC BY-SA 4.0, see [LICENSE-DATA.md](LICENSE-DATA.md). You may use it for anything,
  including commercially, if you give credit and share your changed version under the same licence.
  Images carry their own licences.

Copyright © 2026 The Shobdayon contributors.
