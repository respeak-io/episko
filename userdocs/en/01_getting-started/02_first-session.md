# Your first session

The first time Episko starts, it asks a few questions: which agent does the work, how far it may go alone, whether you want Maintenance, how sessions are sorted, and which folder to start with. If your agent is not signed in, *Sign in* types the command into a terminal and you press Enter. The last page offers a tour. *Skip, use defaults* goes straight to the folder, and *Settings › Guide* opens the setup again later.

The steps below are the same without the setup.

:::steps
### Add a project

Click *Add a project folder* at the top of the sidebar and pick a folder, usually a git repository. It appears in the sidebar under *Projects*.

### Start a session

Select the project and click *Session*. The dialog lets you pick where the agent works: the project folder, an existing worktree, a branch, or a new worktree made on the spot. It shows the checkout's last commit and what is uncommitted before you start.

![The new-session dialog with the repository, its worktrees and branches, and details of the selected worktree](media/new-session.png)

### Ask the agent something

The agent opens in its own terminal, exactly as it would in yours, and you type into it the same way. Claude Code asks whether you trust the folder the first time you use it there.
:::

## Reading the sidebar

Every session has a glyph that says what it is doing. ◆ is waiting for you, ● is working and ✓ has finished its turn. Sessions that need you sort to the top, so with many sessions open you can see which one to look at next.

The inspector on the right shows the selected session's model, how much of its context is used, the files it read and changed, and the tools it called.

## Answering a permission request

When Claude Code asks to run a command or edit a file, the request shows up in the inspector with the command in full. Choose *Allow* or *Deny*, or *In terminal* to answer in the agent's own prompt. Episko plays a sound when a request arrives, in case its window is behind your editor.

![A permission request in the inspector, with the command and the Allow, Deny and In terminal buttons](media/permission.png)

## Choosing the agent

Claude Code is the default. To start a different agent, change *Agent* in Settings › Launching, or set it per project in the project's settings. The new-session dialog also lets you pick the agent for one session.

Claude Code and Codex are fully integrated: Episko reads their live state, answers their permission requests and tracks their usage. Other agents, such as OpenCode, Gemini or Cursor, run in the same panes as plain terminals.
