# How mtos works: a tour of the code

This page explains the code in plain words: what each part does, how the parts talk to each other,
and why things are built the way they are. You don't need to know Electron to follow it.

**Contents**

1. [The big picture](#1-the-big-picture)
2. [Words this page uses](#2-words-this-page-uses)
3. [What happens when mtos starts](#3-what-happens-when-mtos-starts)
4. [The trip one key press takes](#4-the-trip-one-key-press-takes)
5. [The trip one sub-agent request takes](#5-the-trip-one-sub-agent-request-takes)
6. [Every file, in one line each](#6-every-file-in-one-line-each)
7. [The main files, explained](#7-the-main-files-explained)
8. [Where mtos keeps its data](#8-where-mtos-keeps-its-data)
9. [The safety design, and why](#9-the-safety-design-and-why)
10. [Building and checking](#10-building-and-checking)
11. [To change X, look at Y](#11-to-change-x-look-at-y)

---

## 1. The big picture

mtos is an **Electron** app. Electron runs a web page as a desktop window, and gives a separate
"back office" process full access to the computer. mtos keeps those two apart on purpose:

```
 ┌──────────────────────────────── the window ────────────────────────────────┐
 │  renderer.ts  (the screen)                                                  │
 │  panes drawn with xterm.js, layouts, toolbar, Projects page, Settings page  │
 │  No access to files or programs. It can only call the bridge.               │
 └───────────────▲───────────────────────────────────────────┬────────────────┘
                 │ output, status                             │ keys, clicks
 ┌───────────────┴──────────── preload.ts (the bridge) ───────▼────────────────┐
 │  window.shells, window.projects, window.github, window.mtosMode,            │
 │  window.mtosSettings: small fixed sets of functions, nothing else           │
 └───────────────▲───────────────────────────────────────────┬────────────────┘
                 │                                            │
 ┌───────────────┴──────────── main.ts (the back office) ─────▼────────────────┐
 │  starts every pane's PowerShell (node-pty), follows each sub-agent,         │
 │  runs git and gh, asks Windows questions, saves settings                    │
 │   ├─ requests.ts   the gatekeeper: reads and checks sub-agent requests      │
 │   ├─ approval.ts   the approval window                                      │
 │   ├─ projects.ts, github.ts, settings.ts, sessions.ts, summary.ts, ...      │
 └───────────────┬────────────────────────────────────────────────────────────┘
                 │ starts
   PowerShell in each pane ── in a sub-agent's pane: run-agent.ps1 ── claude.exe
```

Three ideas run through everything:

- **The screen never runs anything itself.** It asks the back office through the bridge, and the
  back office checks every message (is it from our window? is the pane number real?).
- **A sub-agent only starts after you approve it**, and the command that starts it is built in the
  back office, never on the page.
- **Each file does one job.** Files with "no window code" (projects, github, settings, sessions,
  summary, permissions, transcript, commandline, git) can be tested with plain Node.

---

## 2. Words this page uses

| Word | Meaning |
|---|---|
| **Pane** | One terminal in the window. Pane 1 is the big one; the others are numbered as they open. |
| **Proctor** | Pane 1 in Proctor mode: the Claude Code session that may ask for sub-agents. |
| **Terminal mode** | Pane 1 is a plain PowerShell, and sub-agents are off. |
| **Sub-agent** | A separate Claude Code session with one task, started in its own pane after you approve it. |
| **Project** | The git folder the Proctor and its sub-agents work in. Opened on the Projects page. |
| **Draft / request** | The Proctor writes a *draft* (JSON); `send-request.ps1` signs it and turns it into a *request*. |
| **Gatekeeper** | The code in `requests.ts` that reads each request and checks it. |
| **Ticket** | A random code main.ts gives the page for an approved sub-agent. The page hands it back when the pane is ready. |
| **owns** | The paths a sub-agent may edit, as listed in its request. |
| **check** | A command (like `npm test`) that must succeed for the sub-agent to pass. |
| **Result / summary** | What mtos writes when a sub-agent's status changes: `results/<name>.json`, and a short `<name>.summary.md` for the Proctor. |
| **Done line** | `[mtos: done]`, which each sub-agent is asked to end its last message with when its task is finished. |
| **Session** | A Claude Code conversation. mtos picks each sub-agent's session ID, so it can find its transcript and reopen it later. |

---

## 3. What happens when mtos starts

1. **Electron runs `launch.cjs`** (package.json's `main`). If any `.ts` file in `src/` is newer than
   its built `.js` in `dist/`, it runs the TypeScript compiler from `node_modules` first (about half
   a second). If the build fails, it says why and offers to start the last build.
2. **`dist/main.js` starts.** It finds `claude.exe` and `git.exe` on PATH, reads `run-agent.ps1`
   into memory, loads `settings.json`, removes the menu bar (its shortcuts would steal keys from
   PowerShell) and opens the window with `src/index.html`.
3. **The page loads** `xterm.js`, then `dist/renderer.js`. `start()` asks the back office for the
   settings and the project info. If a project was given at launch (`--project=<folder>` or the
   `MTOS_PROJECT` variable), it opens it.
4. **Pane 1 is created.** The page sends `shell:start`; main.ts starts `powershell.exe -NoLogo` in a
   pseudo-terminal (node-pty), in the open project or your home folder. The process gets a random
   key in `AGENT_TERMINAL_KEY` and its role in `AGENT_TERMINAL_ROLE` (`proctor` or `terminal`).
   The Proctor also gets `AGENT_TERMINAL_SEND`: the path of `send-request.ps1`.
5. **When a project opens in Proctor mode**, main.ts writes the Proctor's rules into its `CLAUDE.md`
   (asking first if it has its own), adds `.agent-terminal/` to `.git/info/exclude`, and starts the
   gatekeeper, which looks in `.agent-terminal/requests/` once a second.

---

## 4. The trip one key press takes

You press `d` in Terminal 3:

1. Its xterm.js terminal calls `window.shells.write(4, 'd')`. (4 is that pane's number.)
2. The bridge sends `shell:input` to main.ts.
3. main.ts checks the message came from our window, then writes `d` into pane 4's process.
4. PowerShell echoes it. main.ts sends it back as `shell:output` for pane 4.
5. The page draws it in pane 4's terminal.

The app's own keys (Ctrl+Shift+T, 1 to 5, Enter) are caught by the page *before* the terminal sees
them, so they never reach PowerShell or Claude Code.

---

## 5. The trip one sub-agent request takes

Say the Proctor wants a sub-agent to fix tests, with `npm test` as its check.

1. **The Proctor writes a draft**, `.agent-terminal/drafts/fix-1.json`, with `name`, `task`,
   `folder`, `owns`, `readOnly`, and optionally `model` and `check`.
2. **It runs `send-request.ps1 -Name fix-1`.** The script signs the draft with the Proctor's key
   (HMAC-SHA256 of a one-time *nonce* plus the draft) and writes `requests/fix-1.json` as
   `{ body, nonce, sig }`. It deletes the draft. The key itself is never written anywhere.
3. **Within a second, the gatekeeper** (`requests.ts`) reads the file and deletes it. It checks:
   - the signature was made with the Proctor's key, and this nonce wasn't used before;
   - `folder` and every `owns` path are inside the project (links followed; network paths refused);
   - no `owns` path overlaps a queued, running or still-open sub-agent's;
   - there's room for a pane (6 at most);
   - the name (up to 40 characters), task (up to 2000) and check (one line, up to 500) hold no
     control characters and no invisible or direction-changing characters;
   - a check isn't given with `readOnly`.

   If anything fails, it writes every reason to `results/fix-1.json` (`rejected`) and stops.
4. **The approval window opens** (`approval.ts`). You scroll to the end and click Approve.
5. **The folder is checked again**: right after Approve, and again right before the PowerShell
   starts (see [the safety design](#9-the-safety-design-and-why)). If it changed, nothing starts.
6. **main.ts makes a ticket** and sends the page `agent:open`. The page makes a coloured pane and
   calls `startAgent(paneNumber, ticket, ...)`.
7. **main.ts swaps the ticket for the request.** If 2 sub-agents are already running, it queues
   this one (badge *queued*). Otherwise it:
   - notes what was already changed in the `owns` paths (`summary.ts`);
   - writes a fresh `.agent-terminal/run-agent.ps1` from its own copy;
   - writes the task to `.agent-terminal/tasks/fix-1-<random>.json`, with the Claude Code options;
   - starts `powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File run-agent.ps1 -TaskFile <file>`
     in the folder, with role `subagent`, a new key, and three secrets for the script: claude's
     path, the task file's SHA-256 fingerprint and an *end code*;
   - records the session in `agent-sessions.json`, and starts watching its transcript.
8. **`run-agent.ps1`** checks the task file's fingerprint, removes those secrets from its
   environment, takes one last look at its folder, and starts claude with:
   the task, `--permission-mode manual`, maybe `--model`, `--session-id <id>`,
   `--append-system-prompt <the done instruction>`, and either the read-only flags or the edit rules.
9. **You work with it** in its pane. When Claude Code asks you something, the badge says *waiting
   for approval* (the page reads that off the pane's screen).
10. **When its message ends with `[mtos: done]`** (`transcript.ts` sees it in the transcript), main.ts
    runs `npm test` itself, writes the result and summary, and frees its slot, so a queued one can
    start. Its Claude Code stays open (*passed · open*). If it is asked to do more and says done
    again, the check runs again.
11. **When claude exits**, the script runs the check (if claude exited normally), prints
    `-- agent ended --` and a hidden signal carrying claude's exit code, the check's result and the
    end code. main.ts decides *passed* or *failed*, frees its paths, starts the next queued one and
    writes `results/fix-1.json` and `fix-1.summary.md`. The pane carries on as a normal PowerShell.

---

## 6. Every file, in one line each

| File | What it is |
|---|---|
| `package.json` | The project's ID card: its name, its 3 runtime packages, and `main: launch.cjs`. |
| `package-lock.json` | The exact versions of every package, so `npm ci` installs the same ones. |
| `tsconfig.json` | TypeScript settings: compile `src/*.ts` into `dist/`. |
| `launch.cjs` | The first file Electron runs: rebuilds if `src/` changed, then starts `dist/main.js`. |
| `.gitignore` | Leaves out `node_modules/`, `dist/`, shortcuts (`*.lnk`) and `playground/`. |
| `src/main.ts` | The back office: the window, every pane's process, sub-agents from start to end, project and GitHub actions, settings. |
| `src/preload.ts` | The bridge: the only functions the page can call. |
| `src/renderer.ts` | The screen: panes, layouts, divider, zoom, badges, the Projects and Settings pages, the approve keys. |
| `src/index.html` | The page's skeleton: toolbar, the pane area, the Projects page, the Settings page. |
| `src/styles.css` | The page's look: mtos colours, layouts, badges, cards. |
| `src/requests.ts` | The gatekeeper: reads, verifies and checks requests; asks for approval; writes results. |
| `src/approval.ts` | Opens the approval window and waits for Approve or Deny. |
| `src/approve.html` / `approve.css` / `approve.ts` | The approval window's page, its look and its script. |
| `src/approve-preload.ts` | The approval window's own bridge: receive the request, answer. Nothing else. |
| `src/run-agent.ps1` | Starts one sub-agent in its pane, runs its check, and signals the end. |
| `src/send-request.ps1` | The Proctor's send button: signs a draft and turns it into a request. |
| `src/proctor-rules.md` | The rules mtos copies into a project's `CLAUDE.md`. |
| `src/projects.ts` | Checking a project folder, `git init`, writing the rules, the recent list. |
| `src/github.ts` | Talking to git remotes and the GitHub CLI: list, clone, push, create. |
| `src/settings.ts` | Loading and saving the pin and the approve-key settings. |
| `src/permissions.ts` | Turns `owns` paths into Claude Code "allow edit" rules. |
| `src/sessions.ts` | mtos's record of each sub-agent's Claude Code session, for Reopen. |
| `src/transcript.ts` | The done instruction, and the watcher that spots `[mtos: done]`. |
| `src/summary.ts` | What a sub-agent changed (from git), and the summary file. |
| `src/commandline.ts` | Turns a list of arguments into one safely quoted Windows command line. |
| `src/git.ts` | Finds programs on PATH and runs git safely. |
| `assets/` | The logo and icons (`.svg` sources, `icon.ico` and `icon.png` for Windows). |
| `scripts/make-icon.cjs` | Redraws `icon.ico` and `icon.png` from the SVGs. |
| `scripts/make-shortcut.cjs` | Makes an `mtos.lnk` shortcut with the mtos icon. |
| `docs/` | The pictures in the README. |
| `dist/` | The compiled JavaScript that actually runs. Made by the build, not kept in git. |

---

## 7. The main files, explained

### `src/main.ts`: the back office

The biggest file, and the only part with full access to the computer.

- **Panes.** `startProcess()` starts one PowerShell per pane in a pseudo-terminal sized to the pane.
  Each gets a fresh random key and its role. Output goes to the page; in a sub-agent's pane it also
  watches for `run-agent.ps1`'s hidden signals (`watchSignals()`). When pane 1's PowerShell ends,
  the window closes.
- **Sub-agents.** Each approved one becomes an `AgentPane` with a status: `queued`, `starting`,
  `running`, then `passed`, `failed` or `stopped`. `launchAgent()` starts one (at most 2 at once:
  `MAX_RUNNING`), `agentDone()` handles the done line, `finishAgent()` decides the outcome and writes
  the result and summary, `stopAgent()` ends a whole process tree with `taskkill /T /F`, and
  `reopenAgent()` continues a session with `claude --resume`.
- **Projects and modes.** Opening another project, or switching between Proctor and Terminal mode,
  first lists what would end (`whatWouldEnd()`), asks you, stops those sub-agents, and restarts only
  pane 1's PowerShell (`restartFirstPane()`).
- **GitHub.** The `github:*` handlers run `github.ts`. Every push or new repository is confirmed
  with a Windows question here, so nothing on the page can skip it.
- **The window is locked to mtos's page.** Navigating away, opening new windows and embedding other
  pages are all refused. A web link goes to your default browser.
- **Closing.** On quit it stops every sub-agent, then waits until every PowerShell is gone, so
  nothing is left running in Task Manager.

### `src/renderer.ts`: the screen

- **Panes.** `createPane()` builds a title bar and an xterm.js terminal, wires it to
  `window.shells`, and refits it whenever its size changes. Sub-agent panes get the next free colour
  (blue, green, pink, violet, yellow, teal), a status badge, and Stop / Reopen buttons.
- **Layouts.** All panes sit in one CSS grid. A layout is just a recipe for that grid;
  `applyLayout()` applies it without moving any pane's element, so its terminal carries on
  untouched. The divider resizes only when you let go, so programs don't redraw dozens of times.
- **Waiting for approval.** Shortly after a running sub-agent prints something, the page reads its
  visible lines for Claude Code's question ("Do you want to …?" above "1. Yes").
- **The Projects page and Settings page** cover the panes without changing them.
- **The approve keys.** `approveCommand()` checks every rule (a Bash or PowerShell command
  question, the highlight on "1. Yes", on screen for over half a second, a pane you can see) before
  it sends Enter.

### `src/requests.ts`: the gatekeeper

Reads each request once (deleting it at once), works out whose key signed it by trying every
pane's key, refuses replayed nonces and any file holding a `key`, and runs every check, collecting
all the reasons so the Proctor can fix them in one go. Then it asks for approval and, after Approve,
checks the folder again with `folderStillTheSame()`.

### `src/run-agent.ps1` and `src/send-request.ps1`

Both are plain ASCII, because Windows PowerShell 5.1 misreads UTF-8 scripts without a byte-order
mark.

- **`run-agent.ps1`** is copied into the project before every launch, so an edited copy never runs.
  It reads the task as data from the task file, quotes every argument itself, starts claude with
  `ProcessStartInfo` (no shell), runs the check with `cmd.exe /d /s /c "<check>"` from the project's
  top folder (stopped after 10 minutes), and prints the end signal.
- **`send-request.ps1`** stays in the app's folder, outside the project, so no sub-agent can quietly
  change it. It refuses a draft holding a `key`, signs the draft, writes the request in one go and
  deletes the draft. It tells three cases apart first: not an mtos pane, not the Proctor, or no
  project open.

### The smaller helpers

- **`approval.ts` + `approve.*`**: the approval window shows *Works in*, *Will edit*, *Check* and
  *Model* at the top, then the task in a scrolling box, as plain text. Approve unlocks only after
  you've scrolled to the end. Enter, Esc and closing it all mean Deny.
- **`permissions.ts`**: for each `owns` path, two Claude Code rules, `Edit(//c/…/path)` and
  `Edit(//c/…/path/**)`, plus a deny rule for `.agent-terminal`. A path with a character Claude Code
  would read as a pattern gets no rule, so its edits keep asking.
- **`transcript.ts`**: reads the sub-agent's transcript
  (`~/.claude/projects/<folder>/<session>.jsonl`) as it grows, and reports each finished turn whose
  text ends with `[mtos: done]`.
- **`sessions.ts`**: the newest 200 sessions (about 300 bytes each), kept in mtos's own data folder
  and never in the project, where a sub-agent could change them.
- **`summary.ts`**: `changesIn()` asks git for the status of the sub-agent's own paths and
  `git diff --stat`; `plainTail()` cleans a check's output; `writeSummary()` writes the summary.
- **`projects.ts`**: `inspectProject()` checks a folder, `applyRules()` writes the rules between two
  marker lines in `CLAUDE.md` (so they can be updated later without touching your own text), and
  `excludeAppFolder()` keeps `.agent-terminal/` out of git.
- **`github.ts`**: runs `gh` with prompts off, lists repos, clones, pushes and creates. A remote only
  counts as GitHub when its address really is `github.com`, and passwords in addresses are hidden.
- **`settings.ts`**: the pin and the approve keys. A file is saved by writing a temporary copy and
  swapping it in, so a crash never leaves half a file.
- **`commandline.ts`** and **`git.ts`**: safe quoting, and running git with no file-system-monitor
  program, no locks and no password prompts.

---

## 8. Where mtos keeps its data

**In mtos's own data folder**, `%APPDATA%\agent-terminal`:

| File | What's in it |
|---|---|
| `settings.json` | The pin, the approve keys and where they work. |
| `recent-projects.json` | Up to 8 recent projects. |
| `agent-sessions.json` | Each sub-agent's session, for Reopen (the newest 200). |
| `Local Storage/` | The window's saved layout and mode. |

**In each project you open:**

| Path | What's in it |
|---|---|
| `CLAUDE.md` | The Proctor's rules, between two marker lines. |
| `.agent-terminal/drafts/` | Drafts the Proctor writes. |
| `.agent-terminal/requests/` | Signed requests, deleted as soon as they're read. |
| `.agent-terminal/results/` | `<name>.json` and `<name>.summary.md` for each request. |
| `.agent-terminal/tasks/` | Each sub-agent's task file. |
| `.agent-terminal/run-agent.ps1` | A fresh copy of the launcher, written before each start. |

`.agent-terminal/` is listed in `.git/info/exclude`, git's private ignore list on your computer, so
it is never committed. No `.gitignore` is changed.

---

## 9. The safety design, and why

**Why sign requests instead of writing the key in them.** Request files sit in the project, where
sub-agents work. If they held the key, a sub-agent could read a waiting file and make its own
requests. A signature proves the Proctor's key made that exact request, can't be turned back into
the key, fits no other request, and is refused the second time. The key changes every time mtos
starts. (Hiding the requests folder wouldn't help: a shell command the agent runs can read any file
you can.)

**Why look at the folder again after Approve.** The approval window can stay open for minutes. In
that time the folder could be swapped for a link (a junction) that leads somewhere else. So mtos
notes which folder on disk it checked (its volume and file number), and checks again after Approve,
before PowerShell starts, and once more from inside the folder in `run-agent.ps1`. While a program
runs in a folder, Windows won't let that folder be renamed or deleted, so that closes the gap.

**Why refuse invisible characters.** Some Unicode characters don't show, or flip the text around
them. U+202E, for example, makes the rest of a line read right to left, so the window could show
one thing while the agent reads another. Requests with them are refused, with the character's code
and position. Letters from any language are fine.

**Why the task never goes on a command line.** Windows hands a program one string and lets it
split the arguments itself. Windows PowerShell 5.1's `&` builds that string wrongly when an argument
holds quotes: in a test, a task like `a\" --model evil b` became a real `--model evil` flag. So the
task travels in a file checked against a SHA-256 fingerprint, and `run-agent.ps1` quotes every
argument with the same tested rules as `commandline.ts`.

**Why `-ExecutionPolicy RemoteSigned`.** Windows' default policy refuses every `.ps1` file. This
flag applies to that one PowerShell process only: local scripts may run, scripts marked as
downloaded stay blocked. Nothing in Windows' settings changes.

**How mtos knows claude ended.** The pane's process is PowerShell, which keeps running. So
`run-agent.ps1` prints a hidden escape sequence with claude's exit code and a random end code only
that pane's script knows. The script removes the code from its environment before starting claude,
so claude can't fake the signal.

**What read-only means.** A read-only sub-agent gets `--restricted --strict-mcp-config --tools
Read,Glob,Grep --disallowedTools Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch`: three
tools that read and search, kept inside its folder, no MCP servers, and the risky tools named again
in case a future Claude Code adds one to the default set.

**Why only `claude.exe`.** A `claude.cmd` would run through `cmd.exe`, where characters like `&`
and `|` are commands.

**What is still open.** Any program running as you could read the Proctor's key out of its
process's memory. That's accepted for a personal app.

---

## 10. Building and checking

| Command | What it does |
|---|---|
| `npm ci` | Installs the exact packages in `package-lock.json`. |
| `npm run build` | Compiles `src/*.ts` into `dist/` and type-checks everything. |
| `npm start` | Builds, then opens mtos. |

This repository has no automated tests of its own. The app was tested with harnesses kept outside
the repository: they drive the real app with stand-ins for Claude Code and the GitHub CLI, so no
real Claude session starts and nothing goes online. After a change, at least:

1. run `npm run build` and fix any errors;
2. start mtos and check pane 1 shows a PowerShell prompt, **+** opens a pane, and closing works;
3. if you changed sub-agents, open a scratch git project and send one read-only request.

---

## 11. To change X, look at Y

| To change… | Look at… |
|---|---|
| The colours, fonts, spacing | `src/styles.css`, and `THEME` (the terminal colours) in `src/renderer.ts` |
| The toolbar or a page's text | `src/index.html` |
| How layouts arrange panes | `applyLayout()`, `sideShape()` and `proctorShare()` in `src/renderer.ts` |
| The app's keyboard shortcuts | the `keydown` listener in `src/renderer.ts` |
| How many panes or running sub-agents | `MAX_SIDE_PANES` (in both `main.ts` and `renderer.ts`) and `MAX_RUNNING` in `main.ts` |
| What a request may contain, or its checks | `src/requests.ts`, and tell the Proctor in `src/proctor-rules.md` |
| How the Proctor is told to ask | `src/proctor-rules.md` |
| The approval window | `src/approval.ts` and `src/approve.*` |
| How Claude Code is started for a sub-agent | `prepareAgent()` in `main.ts` and `src/run-agent.ps1` |
| What a sub-agent may edit without asking | `src/permissions.ts` |
| The done line | `DONE_LINE` and `DONE_PROMPT` in `src/transcript.ts` |
| The summary file | `writeSummary()` in `src/summary.ts` |
| The Projects page | the "Projects page" part of `src/renderer.ts`, and `src/projects.ts` / `src/github.ts` |
| Settings and the approve keys | `src/settings.ts`, the Settings part of `src/renderer.ts` |
| The icon | the SVGs in `assets/`, then `node_modules\.bin\electron scripts/make-icon.cjs` |
