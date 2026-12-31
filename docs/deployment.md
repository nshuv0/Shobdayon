# Running the site

How to put Shobdayon on a server and look after it. To run it on your own computer, see
[development.md](development.md). How the parts fit together is in
[architecture.md](architecture.md#deployment).

## Deploying with Docker

You need a server with Docker, your domain's DNS pointing at it, and a reverse proxy for HTTPS (see
[HTTPS with your own Caddy](#https-with-your-own-caddy)). `compose.yaml` runs the site and a daily
backup. Then:

```sh
git clone <repository> shobdayon && cd shobdayon
mkdir -p sources backups && sudo chown -R 1000:1000 data sources backups   # the container runs as uid 1000
# Settings, kept out of git: the domain and email
cp config/settings.example.json config/settings.Production.json   # then edit site.domain and mail
cp .env.example .env && chmod 600 .env   # then fill it in: each key is explained there
docker network create caddy   # only if your proxy has no network yet; see the next section
docker compose build
# Put the database in place first: see "The database" below.
docker compose run --rm web bun run shobdayon validate              # register sources and check the data
docker compose run --rm web bun run shobdayon text import locales   # the interface text
docker compose run --rm web bun run shobdayon export      # the files /download/ serves
docker compose up -d
docker compose run --rm web bun run shobdayon user create <you> <your-email> --role superadmin
```

Everything the site keeps lives in `./data` on the host (database, exports, source registry, media),
so rebuilding or updating the image never touches it. The domain is built into the image, so
changing `site.domain` needs `docker compose up -d --build`. Other settings need only
`docker compose restart web`. Every `shobdayon` command runs the same way, for example
`docker compose run --rm web bun run shobdayon validate`. After an import, run `export` again to
refresh the downloads. Deleting an account with credits on current or historical words anonymizes those credits
and disables the old word download. Run `docker compose run --rm web bun run shobdayon export`
to publish the updated file. Keep the hidden `.credit-revision` file with it. Do not serve the
exports directory directly or cache the download at the proxy.

To update the code: `git pull`, then `docker compose up -d --build`.

### HTTPS with your own Caddy

The site opens no port. It joins the Docker network your [Caddy](https://caddyserver.com/) container
is on, where its address is `shobdayon:4321`. The network must exist before the site starts. If it
isn't called `caddy`, put its name in `.env` (`docker network ls` lists them):

```dotenv
SHOBDAYON_PROXY_NETWORK=your_network
```

Add the site to your Caddyfile, with the same domain as `site.domain`, and reload Caddy:

```caddyfile
dict.example.org {
	encode zstd gzip
	reverse_proxy shobdayon:4321
}
```

With another proxy, pass the original `Host`, set `X-Forwarded-Proto`, and replace (don't extend) any
`X-Forwarded-For` the visitor sent: the request limits trust that address. Never publish port 4321.

### The database

Copy an existing `shobdayon.db` to `data/` if you have one. That keeps everything, including the
record of which source page each word came from, which later imports need. Copy it while nothing is
writing to it, or use a copy made by `shobdayon backup`.

You can also fill an empty database from a download:

```sh
docker compose run --rm web bun run shobdayon load data/shobdayon-entries.jsonl
```

A download holds only the words. It has no accounts, history or import records, so do not run the
importers on a database made this way: they would not recognise the words already in it.

## Production email

[Verify a sending domain and create a sending key](https://resend.com/docs/send-with-smtp).
In `config/settings.Production.json`, set the public hostname and a sender on the verified domain.
For example, merge these keys into your existing settings.

```json
{
  "site": { "domain": "dict.example.org" },
  "mail": { "smtpUrl": null, "from": "Shobdayon <no-reply@example.org>" }
}
```

Set the key in `.env` on the server (see [`.env.example`](../.env.example)).

```dotenv
RESEND_API_KEY=replace_with_your_sending_key
```

Compose passes the key to the web container at runtime. After rotating it, run
`docker compose up -d --force-recreate web`. Outside Docker set `SHOBDAYON_ENV=Production`
and `RESEND_API_KEY` in the server process environment. Allow outbound TCP port 465.
An explicit `mail.smtpUrl` overrides both defaults. No account links are printed to the log.

## Encryption keys

Emails, password hashes, IP addresses and the audit log's account details are encrypted in the
database. The server needs the key in `SHOBDAYON_DATA_KEYS`; Production does not start without it.
Development needs no setup: it uses a public key that protects nothing.

Create a key:

```sh
openssl rand -base64 32
```

Add it to `.env` on the server with a short ID of your choice (a-z and 0-9).

```dotenv
SHOBDAYON_DATA_KEYS=k1:replace_with_the_generated_key
```

**Keep a copy of the key somewhere safe, away from the database backups.** If it is lost, emails and
passwords cannot be recovered and nobody can sign in. A backup can be read only with the key that was
in use when it was made.

To change the key, generate a new one and put it first, with the old one after it:

```dotenv
SHOBDAYON_DATA_KEYS=k2:the_new_key,k1:the_old_key
```

1. Run `docker compose up -d --force-recreate web` straight away. The site encrypts everything with
   the first key before it starts. Either every value changes or none does.
2. Run `docker compose run --rm web bun run shobdayon user rekey`. It says which key is in use.
3. Remove the old key from `.env` and run the first command again. Keep the old key for as long as
   you keep backups made with it.

If the data needs a key that is not listed, the site does not start and names the missing ID.

An existing database is encrypted the first time the new version starts. Copy it before upgrading,
because older versions cannot read it afterwards. That copy and any older `data/shobdayon.db.backup-*`
files still hold readable emails, so delete them once sign-in works.

## Application logs

The server writes one JSON object per line in `data/logs/` under the configured data directory.
It keeps 14 UTC days of logs. Set `SHOBDAYON_LOG_LEVEL` to `info` (default), `warn` or `error`
and restart the process. For Docker, edit `.env` and run `docker compose up -d web`.

For a summary of the last day, or of more days:

```sh
docker compose exec web bun run shobdayon logs
docker compose exec web bun run shobdayon logs --days 7
```

It counts requests and emails, and lists failed requests with their cause, other problems and the
slowest pages. At the `warn` and `error` levels successful requests are not logged, so it cannot
count them. To read the log itself:

```sh
tail -f "data/logs/shobdayon-$(date -u +%F).jsonl"
jq -c 'select(.level == "error")' data/logs/shobdayon-*.jsonl
```

Match events by `requestId` to trace a request through mail delivery. `mail.accepted` means
the SMTP server accepted the message. `mail.failed` includes the provider, purpose, duration
and available error codes. Logs use route patterns and omit query strings, cookies, recipient
addresses, message content and raw exception messages.

A failed request names the error's class and the functions it came from, with the file and line in
the built site (`web/dist/server` in the image). The full error is in the console output, near the
same time: `docker compose logs web`. Docker keeps up to 30 MB of that for each container, and
drops it when the container is replaced. It can hold private details, so don't post it publicly.

## Health check and alerts

`/api/health/` answers `ok` (200) while the site can read its database, and `error` (503) when it
cannot. It needs no account, says nothing else and is not logged; only the first failure is, as
`health.failed`. Docker asks it every minute:

```sh
docker compose ps web       # "unhealthy": three checks in a row failed
```

Docker only reports this. It does not restart the site or tell you, and a server that is down cannot
report itself. For an alert, point an uptime service outside the server at
`https://<your domain>/api/health/` and have it expect status 200.

## Backups

`shobdayon backup` saves a checked, compressed copy of the database as
`shobdayon-<UTC time>.db.gz`, and copies uploaded pictures and recordings that are not in the backup
folder yet. The site can keep running. The command keeps every copy from the last 24 hours, one a day
for 7 days and one a week for 4 weeks. Uploads stay in the backup folder even after they are deleted
from the site.

With Docker, the `backup` service does this once a day. Run it by hand before a risky change:

```sh
docker compose run --rm backup bun run shobdayon backup --output backups
docker compose ps backup       # "unhealthy": no new copy for 26 hours
docker compose logs backup     # why
```

If the server existed before this service, create its folder first:
`mkdir -p backups && sudo chown 1000:1000 backups`.

**Keep a second copy somewhere else.** A backup on the server's own disk is lost with it. Either set
`SHOBDAYON_BACKUP_DIR` in `.env` to a folder on another disk (writable by uid 1000), or copy the
folder from another computer every day, for example with cron (`you` must be able to read the folder,
which belongs to uid 1000):

```sh
rsync -a you@server:shobdayon/backups/ shobdayon-backups/
```

A backup does not hold `.env` or `config/`. Keep those separately, above all the
[encryption key](#encryption-keys): without it nobody can sign in to a restored site.

To restore, run these in the project folder as root (`sudo -s`):

```sh
docker compose stop web backup
mkdir data/replaced && mv data/shobdayon.db* data/replaced/   # all of them, also -wal and -shm
gunzip -c backups/shobdayon-<time>.db.gz > data/shobdayon.db
cp -Rn backups/images backups/audio data/                     # skip if there are no uploads
chown -R 1000:1000 data
docker compose up -d
```

Delete `data/replaced` once the site works. Outside Docker, the default folder is `data/backups/`,
and nothing runs the command for you.
