# Contributing to Shobdayon

Thank you for helping. You don't need to write code: correcting one word is a real contribution.
Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Ways to help

| You want to | Do this |
|---|---|
| Correct or add a word | Use the word editor on the website. Until the site is online, open a "Word correction or missing word" issue. |
| Report a bug | Open a "Bug" issue |
| Suggest something | Open an "Idea" issue |
| Fix code or docs | Send a pull request, see below |
| Report a security problem | Report it privately, see [SECURITY.md](SECURITY.md) |

## Rules for word data

Careful, traceable content matters more than speed.

- Never add made-up content, content an AI assistant wrote, or content presented as sourced when it
  is not. Every definition, example and origin must be traceable to its source.
- Your own original writing is welcome. Cite it as `shobdayon`.
- Copy only from sources whose licence allows it.

[docs/contribution-guidelines.md](docs/contribution-guidelines.md) explains editing, review and every
validation rule.

## Pull requests

**Small changes** (a bug fix, a typo, a test, clearer docs): send a pull request directly.

**Large changes** (a new feature, a change to the data model or database, a new dependency, a new
data source): open an issue first and wait until a maintainer agrees. That way you don't spend time
on work that can't be merged.

1. Fork the repository and create a branch from `main`.
2. Set up the project as [docs/development.md](docs/development.md) describes.
3. Make one change per pull request, with tests for new behaviour.
4. Run the checks. CI runs the same ones, and they must pass:

   ```sh
   bun run check
   ```

5. Sign off every commit (next section) and open the pull request.

A maintainer reviews every pull request before it is merged.

## Sign your commits (DCO)

Every commit must be signed off to certify the
[Developer Certificate of Origin](https://developercertificate.org/), which says you have the right to
contribute the work:

```sh
git commit -s -m "Fix search for words with a hyphen"
```

This adds a `Signed-off-by: Your Name <you@example.com>` line from your git settings. Your name and
email become public, so you may prefer
[GitHub's private address](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).
CI fails if a commit has no sign-off. To add it to your last commit, run
`git commit --amend -s --no-edit`.

## Licences for your contribution

- Word data, including suggestions made through issues or the website, and files in `data/`:
  CC BY-SA 4.0.
- Code: MIT.

By signing off, you agree that your work may be distributed under those licences.
