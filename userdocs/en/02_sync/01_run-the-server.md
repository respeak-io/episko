# Run the sync server

The server is `episko-server`, in the `episko-server/` folder of the [Episko repository](https://github.com/respeak-io/episko). It ships with the app's version numbers, so check out the release tag that matches your app.

:::tabs
::tab{title="Docker"}
From the `episko-server/` folder:

```sh
cp .env.example .env     # only if you change a setting
docker compose up -d
```

The database lives in `data/` beside the compose file.

::tab{title="Binary"}
Build it with Rust and start it with a database path:

```sh
cargo build --release
EPISKO_DB=/srv/episko.db ./target/release/episko-server
```

It listens on `ws://127.0.0.1:7878/`.
:::

## Reach it from other machines

The server listens on localhost and does not handle TLS, so put [Tailscale](https://tailscale.com) or a reverse proxy in front of it. With [Caddy](https://caddyserver.com), `reverse_proxy 127.0.0.1:7878` serves it over `wss://` with nothing else to configure.

Traefik and Cloudflare Access work too. If the proxy asks for a password or a token, enter it in the app under *Extra headers* when you pair. The server's [README](https://github.com/respeak-io/episko/blob/main/episko-server/README.md) has a Traefik example and the Cloudflare Access setup.

:::warning
A proxy that redirects to a login page, such as Authelia, Authentik or oauth2-proxy in browser mode, does not work, because the app cannot follow the redirect. Give the server a bypass rule or a service token instead.
:::

## Settings

Every setting is an environment variable, and all of them are optional. Under Docker, put them in `.env`.

| Variable | Default | What it does |
| --- | --- | --- |
| `EPISKO_REGISTER_CODE` | off | Lets people pair with this team code and their own name, without an invite each. At least 12 characters. |
| `EPISKO_HANDOFF` | off | Lets people hand a session to another machine through the server. |
| `EPISKO_HANDOFF_TTL_HOURS` | `72` | How long an unclaimed handoff is kept, from 1 to 720 hours. |
| `EPISKO_HANDOFF_MAX_MB` | `64` | The largest handoff accepted, from 1 to 1024 MiB. |
| `EPISKO_MEMORY` | off | Lets one person's machines share Claude's project memory files. A teammate never receives them. |
| `EPISKO_RETENTION_DAYS` | `30` | How long replaced events are kept. The latest value of each always stays. |

Handoff is off by default because the session's transcript is stored on the server until the other machine picks it up, and a transcript contains everything the agent read. With handoff on, the proxy must pass WebSocket messages of at least 1 MiB.

## Back up and update

The backup is a copy of the database file. Under Docker, stop the container and copy `data/`. The copy holds only hashes of the tokens, so nobody can use it to sign in as one of your machines.

To update under Docker, run `./update.sh` in the `episko-server/` folder for the newest release, or `./update.sh v0.41.0` for a given one. It backs up `data/` before it starts the new version and tells you how to go back if the server does not come up.
