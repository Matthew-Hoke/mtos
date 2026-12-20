# mtos

**A Windows terminal app where one Claude Code session, the Proctor, can hand jobs to other Claude
Code sessions, each in its own pane. Nothing starts until you approve it.**

You can also use it as a plain, tidy terminal: several PowerShell windows side by side in one app.

![mtos: the Proctor on the left, two sub-agents on the right](docs/screenshot.png)

*The Proctor (left) reads the result of a finished sub-agent. On the right, `test-fixer` (blue) has
fixed two tests and passed its check, and `parser-review` (green) is a read-only reviewer still
running. In this picture the sub-agent panes run a stand-in that prints how Claude Code was started,
not a real Claude session, and the Proctor pane shows plain PowerShell instead of Claude Code.*

---

## Download

For Windows 10 or 11 (64-bit). No installer: unzip it and run it.

1. Open the **[latest release](https://github.com/Matthew-Hoke/mtos/releases/latest)** and download
   **`mtos-0.1.0-win-x64.zip`** (about 160 MB).
2. Right-click the zip, choose **Properties**, tick **Unblock** and click **OK**. Without this,
   Windows can block the scripts inside, and the Proctor can't send requests.
3. Unzip it anywhere you like, such as your Documents folder.
4. Open the folder and double-click **`mtos.exe`**. If Windows says *"Windows protected your PC"*,
   click **More info**, then **Run anyway** (mtos isn't signed with a paid certificate).

To remove it, delete the folder. Your settings are in `%APPDATA%\agent-terminal`; delete that too if
you want them gone.

### What else you need

| You need | For | Get it |
|---|---|---|
| **Git for Windows** | Opening a project (mtos uses git to see what each sub-agent changed) | [git-scm.com](https://git-scm.com) |
| **Claude Code** | The Proctor and its sub-agents | [code.claude.com](https://code.claude.com). It must be the Windows install that gives you `claude.exe` on your PATH. mtos won't run a `claude.cmd`. |
| **GitHub CLI** (`gh`) *(optional)* | The "My GitHub repos" list and Upload to GitHub | `winget install --id GitHub.cli`, then `gh auth login` |

Plain terminals need none of these: PowerShell comes with Windows.

---

## What you can do

- **Run several terminals in one window.** The first pane is big; **+** adds up to 6 more.
- **Pick a layout**: Auto, Focus, Columns, Rows or Grid. Drag the big pane's edge, zoom any pane to
  fill the window, and drag the smaller panes to swap them. mtos remembers your choice.
- **Let the Proctor ask for helpers.** In a project, the Claude Code session in the first pane can
  ask for a **sub-agent**: another Claude Code session with one job, in its own coloured pane.
- **Approve every helper yourself.** A window shows where it works, what it may edit, the command
  that checks its work, and its whole task, word for word. Approve stays locked until you have
  scrolled through all of it.
- **Watch each helper's status**: *queued*, *running*, *waiting for approval*, *passed*, *failed*
  or *stopped*. **Stop** one, or **Stop all**.
- **Prove the work is done.** A request can name a **check**, such as `npm test`. A sub-agent only
  passes if the check succeeds.
- **Pick up where a helper left off.** **Reopen** continues its Claude Code conversation in the
  same pane.
- **Work with GitHub**: see your repos, clone one and open it, and push the open project, or make
  it a new repo. mtos always asks before anything is pushed or created.
- **Keep mtos on top** of other windows with the pin, and set a key that answers **1. Yes** when
  Claude Code asks to run a command.

---

## How to use it

### 1. Plain terminals

Start mtos. The big pane is a normal PowerShell in your home folder. Click **+** (or press
**Ctrl+Shift+T**) for more. Close a pane with its **×**, or type `exit`.

If you only want terminals, click **Terminal** in the **Proctor | Terminal** switch at the top.
Every pane is then plain PowerShell, and sub-agents are off.

### 2. Open a project

Click the **house** at the top left. This opens the **Projects page** over your terminals (they keep
running underneath).

![The Projects page: recent projects, your GitHub repos, and Upload to GitHub](docs/projects-page.png)

*Made-up projects and a made-up GitHub account.*

- **Recent projects**, or **Choose a folder…** to pick one. The folder must be a git repository; if
  it isn't, mtos offers to run `git init` there.
- **My GitHub repos**: **Clone and open** puts a copy in a folder you pick and opens it.
- **Upload to GitHub**: push the open project, or make a new GitHub repo for it.

When a project opens in Proctor mode, mtos puts the **Proctor's rules** in its `CLAUDE.md`, so
Claude Code knows how to ask for sub-agents. If the project already has its own `CLAUDE.md`, mtos asks first and adds the
rules at the end. Your own text is never changed.

### 3. Ask for sub-agents

1. In the big pane, type `claude` to start Claude Code. That session is the **Proctor**.
2. Ask it to hand a job to a sub-agent, for example *"have a sub-agent fix the failing tests in
   tests/parser"*.
3. mtos shows the **approval window**. Read it and scroll to the end, then click **Approve** or
   **Deny**.

   ![The approval window](docs/approval-window.png)

4. A new pane opens with the sub-agent's own Claude Code. Edits inside the paths you approved go
   through without asking; every command, and any other edit, still asks you in that pane.
5. When the sub-agent says it's done, mtos runs the check and writes a summary for the Proctor.
   The pane's badge says **passed** or **failed**. You can keep talking to it, **Stop** it, or close it.

At most 2 sub-agents run at once. A third waits as *queued* and starts by itself.

### 4. Settings

The **gear** at the top right opens Settings. The **pin** next to it keeps mtos above every other
window.

![Settings: keep on top, and keys that approve a command](docs/settings-page.png)

**Approve a command:** when Claude Code asks *"Do you want to proceed?"* before a Bash or PowerShell
command, **Ctrl+Shift+Y** answers **1. Yes**. It only works on a command question that has been on
screen for a moment, and only when **1. Yes** is highlighted. You can change the keys, turn them off,
or let them work while you're in another program.

### Keyboard shortcuts

| Keys | What they do |
|---|---|
| **Ctrl+Shift+T** | New terminal |
| **Ctrl+Shift+1** to **5** | Layout: Auto, Focus, Columns, Rows, Grid |
| **Ctrl+Shift+Enter** | Make the focused pane fill the window (again to go back) |
| **Ctrl+Shift+Y** | Answer **1. Yes** to a command question (changeable in Settings) |
| **Ctrl+click** a link | Open it in your web browser |
| **Esc** | Close the Projects or Settings page |

---

## Is it safe?

mtos was built to keep you in charge of what the agents do:

- **Nothing starts without your click.** Every sub-agent waits for Approve, and the task is shown
  exactly as the agent gets it, with invisible or right-to-left trick characters refused.
- **Only the Proctor can ask.** Requests are signed with a secret key that only the Proctor's pane
  has. Sub-agents and plain terminals can't make requests.
- **Helpers stay in their lane.** A sub-agent edits only the paths you approved without asking.
  A read-only one can only read and search files.
- **Nothing leaves without asking.** mtos never pushes or creates a repo without a Windows question
  first, and only clones into a folder you pick. Web links open in your own browser, never inside
  mtos.
- **Nothing is left running.** Closing mtos stops every sub-agent and everything it started.

How each of these works, and why, is in [CODEBASE.md](CODEBASE.md#9-the-safety-design-and-why).

---

## Run it from the source code

You need **Node.js** (which includes npm) and **git**.

```
git clone https://github.com/Matthew-Hoke/mtos.git
cd mtos
npm ci
npm start
```

- `npm ci` installs the exact package versions in `package-lock.json`. Electron downloads its own
  runtime the first time mtos starts.
- `npm start` builds the TypeScript and opens mtos. Run it from a normal terminal: started from
  inside a Claude Code session, that session's settings would leak into every pane.
- To make a desktop shortcut that opens this copy without npm:

  ```
  node_modules\.bin\electron scripts/make-shortcut.cjs %USERPROFILE%\Desktop
  ```

  The shortcut rebuilds the code by itself when you change something in `src/`.

---

## How the code is organized

```
launch.cjs         the first file Electron runs: rebuilds if needed, then starts the app
src/main.ts        the back office: the window, every pane's process, sub-agents, GitHub
src/preload.ts     the bridge between the window and the back office
src/renderer.ts    the screen: panes, layouts, the Projects and Settings pages
src/requests.ts    the gatekeeper that checks each sub-agent request
src/approval.ts    the approval window (its page: approve.html, approve.css, approve.ts)
src/run-agent.ps1  starts one sub-agent inside its pane
src/send-request.ps1  the Proctor's "send" button: signs a request
src/proctor-rules.md  the rules mtos puts in a project's CLAUDE.md
assets/ scripts/   icons and logo, and helper scripts
```

**[CODEBASE.md](CODEBASE.md)** explains every file in plain words, what happens step by step when
mtos starts and when a sub-agent is requested, where mtos keeps its data, and where to look to
change something.

---

## Known limits

- Windows only. Panes run Windows PowerShell 5.1 (`powershell.exe`).
- Up to 6 extra panes, and 2 sub-agents running at once.
- There's no copy shortcut or right-click menu for terminal text yet.
- The approve keys and the *waiting for approval* badge recognise Claude Code's questions by their
  wording on screen. If a future Claude Code words them differently, they stop matching.
- In File Explorer, `mtos.exe` shows Electron's icon. The window and the taskbar show the mtos icon.

---

## What's next: sub-agents in an Ubuntu box (a plan, not built yet)

> **Nothing in this section is in the current download.** It is the plan for the next big step,
> and it is still a draft.

Today a sub-agent runs on Windows, next to your files and your logins. The plan moves every
sub-agent into a locked-down Ubuntu "box" (WSL) that can't reach your PC or your logins. Inside
it, Claude talks only to Anthropic, and commands can reach package sites at most. The Proctor stays
on Windows and is the only part with the open internet. Think of the Proctor as
the customs desk, which finds and checks outside code, and the box as the workshop, where
sub-agents can work without stopping to ask, because nothing in there can do harm outside it.

**Three modes.** mtos always starts as a plain terminal. Proctor mode has two speeds: Regular,
where you approve things as they happen, and Overnight, where only things you approved earlier run
and everything new waits on a morning list.

![The three modes: Terminal, Proctor Regular and Proctor Overnight, and how you get into each](docs/box-plan/1-modes.png)

**Regular: who sits where.** Windows on the left, the box on the right. Every yellow *YOU* is a
step that waits for your click. The box can't reach out (the red line); Windows reads results out
of it.

![Regular mode: the Proctor and mtos on Windows, the reviewer, library and sub-agents in the Ubuntu box, with your approvals marked](docs/box-plan/2-diagram-regular.png)

**Overnight: the same walls, fewer clicks.** Sub-agents start by themselves, but only with code you
already approved. Anything new goes on the morning list.

![Overnight mode: sub-agents start automatically, downloads and bringing work back wait for morning](docs/box-plan/3-diagram-overnight.png)

**Terminal mode stays exactly as it is.** No Proctor, no sub-agents, no box.

![Terminal mode: four plain PowerShell panes](docs/box-plan/4-terminal.png)

**A repo's trip through customs.** Outside code is downloaded as files only, read line by line by
a read-only reviewer inside the box, and used only after you approve that exact version.

![The seven steps a repo goes through: find, download, deep read, report, approve, use, bring back](docs/box-plan/5-repo-steps.png)

**Who approves what, and what has to be true first.** Phase 0 closes the box's remaining gaps
before anything else is built.

![Who approves each step in Regular and Overnight, and the Phase 0 checklist: four items done, six to do](docs/box-plan/6-approvals-and-phase0.png)

**Build order and open questions.**

![Phases 0 to 6, and five questions still to answer](docs/box-plan/7-build-order-questions.png)
