# Contributing to Episko

Bug reports, ideas and pull requests are all welcome. Episko is small and moves fast, so a short issue before a large change saves you from building on ground that is about to shift.

## Questions, ideas, bugs

- Questions and loose ideas go in [Discussions](https://github.com/respeak-io/episko/discussions).
- Bugs and concrete feature requests go in [Issues](https://github.com/respeak-io/episko/issues/new/choose). The forms ask for your OS, the Episko version and which agent CLI the session ran, because most bugs depend on one of the three.
- Security problems: please don't open a public issue. [Report them privately](https://github.com/respeak-io/episko/security/advisories/new) or email info@respeak.io.

## Before you change code

Read [`CLAUDE.md`](./CLAUDE.md). Despite the name it is the architecture guide for humans too: the invariants that keep the app working, the commands, and a pointer to the design note in [`docs/`](./docs/) for each area. Read the note for the area you are touching. They record the bugs that shaped each rule, and most of the rules look arbitrary until you have read why.

Two rules are easy to miss:

- Shared features depend on capabilities, and only provider adapters name a vendor. A new `if (claude)` in shared UI will be sent back. [`docs/providers.md`](./docs/providers.md) explains the pattern.
- Comments say what the code can't: a reason, an invariant, a pointer. One or two lines. `test/comments.test.ts` enforces the length.

## Setup

You need Node (the version in `.nvmrc`), [pnpm](https://pnpm.io/), stable Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm tauri dev
```

Run the dev build from a terminal outside Episko. Anything started inside an Episko pane becomes its descendant and is filtered out of the external-session list.

## Checks

CI runs these on macOS and Windows, and a PR has to pass all of them:

```sh
pnpm build                                   # typechecks src/ and test/, then bundles
pnpm test                                    # vitest
cd src-tauri && cargo test
cd src-tauri && cargo clippy --all-targets -- -D warnings
```

Run `rustup update stable` first. A local toolchain that is a few weeks old passes clippy lints that CI's newer one rejects.

About half the Rust is behind `#[cfg(target_os = ...)]`, so your machine only compiles its own half. [`docs/testing.md`](./docs/testing.md) describes the cfg-flip trick that type-checks the other one.

There is no end-to-end harness. Code that owns the DOM is tested by hand, and [`RELEASE.md`](./RELEASE.md) is the checklist.

## Pull requests

- Branch from `dev` and open the PR against `dev`. `main` only moves at a release.
- Keep a PR to one change. A refactor that a feature needs can go first as its own PR.
- Fill in the template, including the agent-compatibility checklist.
- If your change makes a doc in `docs/` or `CLAUDE.md` wrong, fix the doc in the same PR. When the code and a doc disagree, the code is right.
- You don't need to touch `CHANGELOG.md`. Its `Unreleased` section is drafted from the commits before a release, so write commit messages that say what changed for someone using the app.

Coding agents are welcome to write the code. You are still the one who reads the diff before it reaches review.

## License

Episko is MIT licensed. By opening a pull request you agree that your contribution is published under the same license.
