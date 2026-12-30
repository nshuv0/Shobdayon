# Security policy

## Supported versions

Security fixes go into the `main` branch. Older commits are not patched.

## Reporting a vulnerability

**Please don't open a public issue, pull request or website report for a security problem.**

Report it privately with
[GitHub's form](../../security/advisories/new) (the **Security** tab, then **Report a
vulnerability**). Only the maintainers can read it.

Please include:

- what an attacker could do
- the steps to reproduce it, or a small example
- the page, command or file involved, and the commit you tested

## What happens next

A maintainer replies in the same private thread, confirms the problem and works on a fix with you.
Once the fix is out, we publish an advisory and credit you, unless you would rather not be named.
Please keep the details private until then.

Shobdayon is run by volunteers, so we can't promise a reply time, and there is no paid bounty.

## Testing safely

Test on your own copy ([docs/development.md](docs/development.md)), not on the live site. Never
access other people's accounts or data, and don't run load or denial-of-service tests.
