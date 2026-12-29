# Install Episko

Episko runs on macOS with Apple silicon and on Windows 10 and 11. Intel Macs and Linux have no release build.

You also need at least one coding agent on your `PATH`, such as [Claude Code](https://claude.com/claude-code) or Codex. Episko starts the agent for you; it does not include one. If there is none yet, the setup on the first start offers to install one.

:::steps
### Download

Get the latest build from the [releases page](https://github.com/respeak-io/episko/releases/latest): the `.dmg` for macOS, the `.msi` or `.exe` for Windows.

### Install on macOS

Open the `.dmg`, drag Episko into Applications and start it. The app is signed by Respeak GmbH and notarized by Apple, so macOS opens it without a warning.

### Install on Windows

Run the `.msi` or the `.exe`. Both are signed by Respeak GmbH. If SmartScreen warns on the first start, choose *More info*, then *Run anyway*.
:::

## Updates

Episko checks for a new release when it starts and offers the update in the status bar. It never installs one on its own, because the restart would end your running sessions. You choose when.

:::note
Episko has no account and no server of its own. Your agents talk to their own providers as they always did, and Episko listens to them on your machine.
:::
