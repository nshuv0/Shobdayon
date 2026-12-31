# The website for Angular developers

This guide explains how the website works if you know Angular and have not used Astro. It follows
three actions from the click to the database: searching, signing in and editing a word. For the full
design, see [architecture.md](architecture.md).

## The main difference

In a typical Angular app, the browser runs the app and asks an API for data:

```text
browser: component -> service -> HttpClient  ==HTTP==>  server: controller -> database
```

Here, the server builds the whole page and sends finished HTML:

```text
browser: link or form  ==HTTP==>  server: page -> function -> database -> HTML
```

So do not look for the API call behind a page. A page imports a function and calls it, and that
function reads SQLite directly.

## Where the code is

| Folder | What it holds | Closest thing in Angular |
|---|---|---|
| `web/src/pages/` | One file per URL | Routes and their components |
| `web/src/components/` | Reusable pieces of a page | Components |
| `web/src/layouts/` | The frame around a page (header, menu, footer) | App shell with `<router-outlet>` |
| `web/src/lib/` | Server helpers: queries, sign-in, the editor | Services, but they run on the server |
| `web/src/scripts/` | The code that runs in the browser | Directives with DOM code |
| `web/src/middleware.ts` | Runs before every request | HTTP interceptor, on the server |
| `src/` | The rules: accounts, editing, validation, database | Your backend |

`web/` decides what to show. `src/` decides what is allowed and saves it. The command line tool uses
`src/` too.

## Reading an `.astro` file

An `.astro` file has two parts. This is a shortened `web/src/pages/word/[id]/index.astro`:

```astro
---
// Part 1: TypeScript. Runs on the server, once per request.
const id = idOfSlug(Astro.params["id"] ?? "");
const entry = id === null ? null : getEntry(id);
if (entry === null) return Astro.rewrite("/404/");
---
<!-- Part 2: the HTML to send. -->
<Base title={entry.lemma}>
    <WordView entry={entry} />
</Base>
```

Part 1 never reaches the browser. A `console.log` there prints in the terminal, not in the browser
console. Nothing re-renders later either: when the HTML is sent, the page is done.

| Angular | Astro |
|---|---|
| `{{ name }}` | `{name}` |
| `[title]="name"` | `title={name}` |
| `@if (ok) { <p>Hi</p> }` | `{ok && <p>Hi</p>}` |
| `@for (w of words; track w.id) { <li>{{ w.lemma }}</li> }` | `{words.map((w) => <li>{w.lemma}</li>)}` |
| `input()` or `@Input()` | `const { entry } = Astro.props;` |
| `<ng-content />` | `<slot />` |
| Route `word/:id` | File `pages/word/[id]/index.astro` |
| `route.snapshot.params['id']` | `Astro.params["id"]` |
| `router.navigate(...)` | `return Astro.redirect(...)` |
| `(click)="save()"` | A form post, or `addEventListener` in a `<script>` |

A `<script>` tag in an `.astro` file is the exception: it runs in the browser. Our scripts start on
the `astro:page-load` event, because moving between pages swaps the content without a full reload.

`t("nav.about")` is interface text in the visitor's language, much like a translate pipe. It is
global, so there is no import. The texts are in `locales/bn.json` and `locales/en.json`.

## Flow 1: searching

The browser asks the server while you type, but it gets back finished HTML, not data to render.

1. **Browser.** You type in the box from `web/src/components/Search.astro`. Its script,
   `web/src/scripts/search.ts`, waits 80 ms after the last key, then fetches `/search/?q=...`.
2. **Page.** `web/src/pages/search/index.astro` is a partial page: it returns only the list, without
   the header and footer around it.
3. **Query.** `web/src/components/SearchResults.astro` calls `search()` in `web/src/lib/search.ts`,
   which finds and ranks the words, and turns the results into links.
4. **Browser.** The script puts that HTML in the dropdown and, on the home page, changes the address
   to `/?q=...`.

Opening `/?q=...` directly shows the same dropdown, because the home page uses the same component.

The word editor's tag fields are the one place that calls a JSON API: `/api/search.json?q=...`
(`web/src/pages/api/search.json.ts`). A `.ts` file in `pages/` that exports `GET` or `POST` is an
endpoint, like a controller method. Each row is an array, not an object:
`[lemma, slug, meaning, draft, homograph]`, the type `SearchRow` in `web/src/lib/db.ts`.

## Flow 2: signing in

There is no sign-in API. The form posts to its own page, `web/src/pages/login.astro`, so one file
both shows the form (GET) and handles it (POST).

1. **Browser.** `<form method="post">` sends the fields. No JavaScript of ours is involved.
2. **Page.** `Astro.request.method` is `"POST"`, so the page reads the form and calls `login()`.
3. **Rules.** `login()` in `src/auth/flows.ts` limits attempts, checks the password, creates a row
   in `sessions` and returns a token.
4. **Page.** `setSessionCookie()` puts the token in the `sid` cookie, and the page redirects. If
   sign-in failed, the page shows the form again with an error.

From then on, the browser sends the cookie by itself. There is no token in local storage and no
interceptor that adds a header. On every request:

- `web/src/middleware.ts` turns the cookie into a user and stores it in `Astro.locals.user`.
- A protected page checks it at the top, as a route guard would:

```ts
const user = requireUser(Astro, "changes.review");
if (user instanceof Response) return user; // a redirect to sign-in, or 403
```

Which role has which permission is decided in one place: `src/auth/permissions.ts`.

## Flow 3: editing a word

1. **Page.** `web/src/pages/word/[id]/edit.astro` checks the user, loads the word and calls
   `runEditor()` in `web/src/lib/edit.ts`.
2. **Form.** On GET, `formFromEntry()` turns the word into form fields, and
   `web/src/components/EntryEditor.astro` draws them.
3. **Browser.** `web/src/scripts/editor.ts` adds, moves and removes rows. When you submit, it names
   the fields by their position, such as `senses[0][examples][1][text_bn]`. This does the job of a
   `FormArray`.
4. **Back to the word.** On POST, `runEditor()` runs again. `entryFromForm()` in `src/edit/form.ts`
   turns the fields back into a word.
5. **Save.** The person's role decides what happens:

| Who | Function | Result |
|---|---|---|
| Contributor | `saveProposal()` in `src/edit/proposals.ts` | Waits in `proposals` for a maintainer |
| Trusted contributor and above | `publishEdit()` in `src/edit/words.ts` | Live at once |
| Maintainer approving a proposal | `approveProposal()` in `src/edit/proposals.ts` | The proposal goes live |

6. **Check.** All three validate the word first. If there are errors, nothing is saved, and the page
   comes back with the errors next to the fields.
7. **Database.** Changes that go live pass through `commitChange()` in `src/edit/history.ts`. It
   writes the word and a new history version together, and refuses if someone else saved the word
   after you opened it.
8. **Browser.** The page redirects to the word, the proposal or the new version.

The **Preview** button takes the same path with `intent=preview`. The server returns a page, nothing
is saved, and the script shows that page's preview in a dialog.

## Where to make a change

| To change | Look in |
|---|---|
| What a page shows | Its file in `web/src/pages/`, then the components it uses |
| Words on a button or label | `locales/bn.json` and `locales/en.json`, then see below |
| Colours and spacing | `web/src/styles/`: `base.css` for the colours, then one file per area (listed in `global.css`) |
| What data a page gets | `web/src/lib/db.ts` |
| Who may do something | `src/auth/permissions.ts` |
| What happens on save | `src/edit/` |
| Database tables | `src/db/schema.ts`, following [contribution-guidelines.md](contribution-guidelines.md#changing-the-database-schema) |

The site reads interface text from the database, not from the files. After editing `locales/`, run
`bun run shobdayon text import locales` and restart the site. The import makes the database match
the files, so it replaces any text edited on the site.

## Working on it

```sh
bun run web:dev     # development server: shows your changes as you save
bun run check       # type check, lint, tests and schema check, before you share a change
```

`bun run web:start` runs the last build, so it does not show new changes until you run
`bun run web:build` again.

To see a flow for yourself, open the browser's Network tab:

- **Search:** type a word, and a `/search/` request appears each time you pause.
- **Open a word:** the response is HTML with the meaning already in it.
- **Sign in:** a `POST` to `/login/`, then a redirect.

Good files to read first, from easy to hard: `pages/about.astro`, `pages/browse/[letter].astro`,
`pages/login.astro`, `components/Search.astro`, then `lib/edit.ts` (all in `web/src/`).
