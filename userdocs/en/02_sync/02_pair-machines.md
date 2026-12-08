# Pair your machines

Each person on a server has a name, and each of their machines is paired under it. Your machines share your personal data. Teammates under other names share only the team's.

## Your first machine

:::steps
### Get a code

On the server, create a one-time code for your name:

```sh
episko-server invite ana
```

Under Docker, run it inside the running container: `docker compose exec episko-server episko-server invite ana`. The code looks like `EPSK-XXXX-XXXX` and works once, for ten minutes.

If the server has a team code (`EPISKO_REGISTER_CODE`), you can skip this step and use the team code instead.

### Pair in Episko

Open Settings › Sync. Enter the server's address, the code, your name and a name for this machine, then click *Pair*.

If a proxy in front of the server needs a password or a token, add it under *Extra headers*, one `Name: value` per line. The headers are stored with the sync token and never shown again.
:::

## Another machine of yours

On a machine that is already paired, click *Add a machine* in Settings › Sync. It shows a code that works once, for a few minutes. Enter that code on the new machine and leave the name empty: the code already knows who you are.

## Teammates

With a team code on the server, a teammate enters the team code and their own name, and nobody has to create an invite for them. A name can be claimed only once, so the team code cannot be used to read someone else's settings. Without a team code, create an invite for each teammate with `episko-server invite <name>`.

## When a setting arrives from another machine

A setting changed on another of your machines is not applied by itself. Episko lists it in a review dialog, and you tick the ones you want. *Later* decides nothing. *Keep mine, always* stops that setting from syncing in either direction, and Settings › Sync lets you choose this per setting. Accepted settings take effect after a reload.

## Remove a machine

*Forget this machine* in Settings › Sync unpairs the machine you are on. To shut out a machine you no longer have, list the devices on the server and revoke it:

```sh
episko-server devices
episko-server revoke <device>
```

A revoked machine stops syncing and asks to be paired again.

:::tip
If the server cannot be reached, Episko shows a red badge in the top bar and says *Unreachable* in Settings › Sync. Everything else keeps working, and the changes wait until the server is back.
:::
