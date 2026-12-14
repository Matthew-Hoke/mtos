# agent-terminal (mtos)

A Windows desktop app that runs real PowerShell terminals in panes, and lets a "Proctor" agent ask
for sub-agents. Built one step at a time. Its logo and colours are **mtos**: near-black, off-white
and an orange cursor bar.

![mtos: the Proctor on the left, and two sub-agents on the right, each in its own colour](docs/screenshot.png)

*The Proctor (left) checks its results while two approved sub-agents run on the right: a
read-only reviewer in blue and a test fixer in green. In this picture the sub-agent panes run a
stand-in that prints how Claude Code was launched, instead of a real Claude session.*

- **Step 1:** one window with one PowerShell. Typing, colours, resizing and Ctrl+C work, and
  closing the window ends PowerShell.
- **Step 2:** the first terminal is the **Proctor**, always the largest pane, on the left. The
  **+** button or **Ctrl+Shift+T** opens more terminals as smaller panes, in a grid on the right
  (up to 6). Each pane has a title bar with its name and a close button.
- **Step 3:** the Proctor can request **sub-agents** by writing JSON files. The app checks
  each request, asks you to approve it, and only then opens a pane running Claude Code with the
  task as its prompt.
- **Since step 3:** a sub-agent's pane is a real PowerShell that runs claude through
  `run-agent.ps1`, and stays usable after claude exits. Each sub-agent gets its own colour. The
  app wears the mtos logo and colours.
- **Layouts:** five layouts in the toolbar. In the default one, the Proctor gives up room as
  more panes open. You can also drag the Proctor's edge, make any pane fill the window, and drag
  panes to swap places.
- **Review fixes:** the Proctor's key is never written into any file: requests are *signed*.
  Read-only sub-agents can only read and search. Web links open in your browser, never inside
  mtos, and nothing can make the window load another page. A pane closing on its own, or a click
  on the toolbar, no longer takes the keyboard from the terminal you're typing in.
- **Step 4:** mtos works on **real projects**. You pick the project folder (it remembers recent
  ones). Every sub-agent pane has a **status badge** and a **Stop** button,
  and the toolbar has **Stop all**. A request can name a **check** (like `npm test`) that must
  succeed for the sub-agent to pass. When a sub-agent ends, mtos writes a **summary** for the
  Proctor. The desktop shortcut rebuilds the code by itself when it has changed.
- **Step 5:** mtos opens **straight to the terminals**, in your home folder, with no project
  needed. The **house** at the top left opens the **Projects page**: recent projects, **your GitHub
  repos** (with Clone and open), and **Upload to GitHub** for the open project. A **Proctor |
  Terminal** switch picks between the Proctor with sub-agents and plain PowerShell windows only.
- **Pin and Settings:** the **pin** keeps mtos on top of every other window. The **gear** opens
  **Settings**, where you can set keys that answer **1. Yes** when Claude Code asks to run a Bash or
  PowerShell command, inside mtos or from any program.
- **Speed updates (now):** a sub-agent's edits inside its own paths go through **without asking**
  (commands still ask). A sub-agent says when it is **done**: mtos runs its check at once and frees
  its place, while its Claude Code stays open for you. An ended sub-agent can be **reopened** where it
  left off, from its pane or by the Proctor. The Proctor's rules teach it to write short, focused tasks.

## Run it

Double-click the **mtos** shortcut on the Desktop. Or, from a terminal in this folder:

```
npm start
```

The shortcut starts Electron on this folder directly: no console window, no npm and no VS Code.
Electron then runs `launch.cjs`, which rebuilds the code first if anything in `src/` changed since
the last build (it takes about half a second). To make another shortcut:

```
node_modules\.bin\electron scripts/make-shortcut.cjs <folder to put it in>
```

If you use `npm start`, run it from a normal terminal, such as VS Code's. Started from inside a
Claude Code session, that session's settings leak into every pane. The shortcut always starts
clean.

mtos opens straight to the terminals, in your home folder. To use sub-agents, click the house at
the top left and open a project (below). Then type `claude` in the Proctor pane and ask it to hand a
task to a sub-agent. It learns how from the Proctor's rules, which mtos puts in the project's
`CLAUDE.md`.

## Starting up, and the Projects page (step 5)

**No project at the start.** mtos opens straight to the terminals. The Proctor and every **+** pane
start in your **home folder** (`C:\Users\<you>`), as a normal PowerShell would. Sub-agents are off
until a project is open:
- the toolbar shows an **Open a project to use sub-agents** button (it opens the Projects page);
- nothing reads requests, and no `.agent-terminal` folder is made anywhere;
- if the Proctor tries anyway, `send-request.ps1` answers "Not sent: no project is open in mtos, so
  sub-agents are off. Open a project to use sub-agents: click the house at the top left of mtos and
  pick one".

**The house.** The house icon at the top left of the toolbar opens the **Projects page** over the
terminals. The panes are only hidden underneath: nothing is closed, restarted or even resized, so
whatever runs in them carries on. **Back to terminals**, **Esc** or the house again closes the page,
and the keyboard goes back to the pane you were typing in. While the page is open, nothing you type
reaches a terminal, and the pane keys (Ctrl+Shift+T and the layouts) do nothing.

The page has three sections.

### 1. Recent projects

Your **recent projects** (up to 8, newest first; ones that no longer exist are left out; the open one
is marked *open now*) and **Choose a folder…**, which opens Windows' own folder picker. Opening a
folder:

1. **Checks it.** It must exist and be on this computer (no `\\server\share` network folders). It
   must be a **git repository**, because mtos uses git to show what each sub-agent changed. If it
   isn't one, mtos says so and offers **Run git init here**, which creates an empty repository
   (a hidden `.git` folder) and changes nothing else. A folder that sits inside another
   repository which ignores it (as mtos's own `playground/` is) counts as "not a repository" too:
   git couldn't see changes there.
2. **Puts the Proctor's rules in place** (in Proctor mode only). The rules (`src/proctor-rules.md`)
   tell the Proctor how to ask for sub-agents. If the project has **no** `CLAUDE.md`, mtos writes
   one with the rules. If it **has its own**, mtos asks first: **Add the rules** puts them at the
   end, and your own text stays exactly as it was; **Open without them** changes nothing (but then
   the Proctor won't know how to ask). The rules sit between two marker lines, so later mtos can
   tell when its copy is out of date and ask before updating only that part.
3. **Keeps `.agent-terminal` out of git**, by adding it to `.git/info/exclude`: a list of ignored
   files that stays on this computer and is never committed or shared. No `.gitignore` is written.
4. **Remembers it** among the recent projects (in `recent-projects.json`, in Electron's own settings
   folder, `%APPDATA%\agent-terminal`).
5. **Moves the first pane there.** The Proctor's PowerShell restarts in the project, with a grey
   "-- The Proctor now works in … --" line. The other terminals stay where they are, still running.
   The toolbar shows the project's name (point at it for the full path), and the window title
   becomes `mtos — <project>`.

**Opening a different project asks first** if anything would end: a sub-agent that is queued,
running or waiting for your approval, or a program running in the Proctor's pane (such as Claude
Code). A Windows question names each one. **Cancel** changes nothing. **Open** stops those
sub-agents, with everything they started; their results say `stopped`, "because another project was
opened". Then the project opens as above. Sub-agents always belong to the project they were asked
for in, so a request from the old project is never read in the new one.

A project can also be given when mtos starts, with `--project=<folder>` or the `MTOS_PROJECT`
environment variable; the tests use that.

### 2. My GitHub repos

Every repository your GitHub account can reach (your own, ones you were invited to, and your
organisations'), newest push first, each with its name, **Private** or **Public** (or Internal),
and when it was last updated. A box above filters them by name, and **Refresh** asks again. mtos
uses the **GitHub CLI** (`gh`), which you sign in to once, so mtos never sees a password or token.
It asks `gh api --paginate "user/repos?…"`.

**Clone and open** asks where to put it (Windows' folder picker), clones it into a new folder named
after the repository (`gh repo clone`), then opens it like any project. It refuses if that folder
already exists, so nothing is ever cloned over your files.

If something is wrong, the section says what, and the exact command to fix it (with a **Copy**
button), instead of failing:

| What's wrong | What it shows |
|---|---|
| gh isn't installed | `winget install --id GitHub.cli`, then `gh auth login` |
| gh isn't signed in | `gh auth login` |
| gh failed (offline, say) | gh's own message, and **Refresh** to try again |

mtos looks for `gh.exe` on PATH, then in its usual install folders, so it works even when mtos was
started before gh was installed. It runs gh with no prompts allowed (so it can never wait for an
answer you can't see) and with no colours or progress spinners.

### 3. Upload to GitHub

For the open project: its **branch**, its **git remotes** (each with its address, and its GitHub
name when it is a GitHub repository), and whether it has **commits that aren't pushed**. mtos never
fetches by itself, so "pushed" means "as of the last time git talked to the remote". The page says
so under the count.

- **Push \<branch\>** appears when there is something to push. If the branch isn't linked to a
  remote branch yet, it pushes to `origin` (or the only remote, or the one you pick) and links them.
- **No remote?** It offers **Create GitHub repo and push**: a name (it suggests the folder's
  name), **Private** (picked by default) or **Public**. mtos runs
  `gh repo create <name> --private --source <project> --remote origin --push`, which creates it
  under your account, adds it as `origin` and pushes the branch.

**Nothing is ever pushed, created or changed on a remote without a Windows question first.** It
shows the **repository's name**, whether it is **private or public** (asked from GitHub for an
existing repository), the **branch** (and where it goes, such as `main → origin/main`) and how many
commits will go. **Cancel** is the default button, so Enter and Esc never send anything. The question
comes from mtos's main process, so nothing on the page can answer it for you. If git or gh refuses
(your own pre-push safety hook, for example), the page shows their message line by line.

## Proctor and Terminal modes (step 5)

The **Proctor | Terminal** switch in the toolbar picks what the first pane is:

- **Proctor** (the default): the first pane is the **Proctor**, which can ask for sub-agents once a
  project is open. Everything above applies.
- **Terminal**: mtos is just a tidy way to keep several PowerShell windows in one app. The first
  pane is **Terminal 1**, a plain PowerShell like the others: no Proctor, no key to send requests,
  no sub-agents, nothing reads requests, and opening a project never writes rules into its
  `CLAUDE.md`. The house, the layouts, + and GitHub all work the same.

Switching restarts **only the first pane's PowerShell** (in the open project, or your home folder),
with a grey line saying which mode it is now in. The other panes are left alone. If something would
end, mtos asks first and names it: a program running in the first pane, or (switching to Terminal)
sub-agents still at work, which are then stopped "because Terminal mode was turned on". Switching
back to Proctor puts the rules in the open project, asking first if it has its own `CLAUDE.md`.
mtos remembers the mode for next time.

**Why the restart note travels in a variable:** the grey line names the folder, and the new
PowerShell prints it itself. Writing the name into PowerShell's command would be risky: PowerShell
reads `'` and the curly quotes `‘ ’` alike as quote marks, so a folder named `it’s` could end the
quoted text early and run the rest of its name as a command. So the note goes in an environment
variable, which PowerShell only ever treats as text, and is removed once printed. The tests open a
folder named ``q’; echo INJECTED-5; ’q '$(echo INJECTED-6)'`` to prove nothing in a name runs.

`playground/` is no longer special: it is just a place for trial copies, such as
`playground/alarmme`, a copy of AlarmMe with its own git repository. Its old `CLAUDE.md` is gone:
Claude Code also reads the `CLAUDE.md` of every folder above the one it starts in, so a second copy
of the rules there would have doubled up in `playground/alarmme`.

## The pin and Settings

**The pin** (at the right end of the toolbar) keeps mtos **on top of every other window**, whatever
you click: another program, the desktop, even the taskbar. It turns orange while pinned. Click it
again to unpin. mtos remembers it for next time. While pinned, mtos's own windows (the approval
window for a sub-agent, and its questions) stay on top too, so they can't hide behind mtos.

**The gear** opens the **Settings page**. Like the Projects page, it covers the terminals without
changing them, and **Back to terminals**, **Esc** or the gear again closes it. It has:

- **Window:** *Keep mtos on top of every other window*, the same as the pin.
- **Approve a command:** keys that answer **1. Yes** when Claude Code asks "Do you want to
  proceed?" before it runs a **Bash or PowerShell command**, in any pane: a sub-agent's, the
  Proctor's, or a terminal where you started `claude` yourself. They start as **Ctrl+Shift+Y**.
  - **Change keys**, then press the new ones. They need at least two of Ctrl, Alt and Shift, plus a
    letter, a digit or F1 to F12, so they can't get in the way of typing or of a terminal's own keys
    (Ctrl+C and the like). Keys mtos already uses (Ctrl+Shift+T and 1 to 5), and the copy and
    paste keys (Ctrl+Shift+C and V), are refused. Esc cancels.
  - **Turn off**, and **Use Ctrl+Shift+Y** to go back to the default.
  - **Where the keys work:** *only while mtos is the window in front* (the default), or *anywhere in
    Windows*. "Anywhere" means Windows hands those keys to mtos whatever program you're in, which
    pairs well with the pin: you see the question in the pinned mtos and answer it without leaving
    your work. If another program already has those keys, Windows says no, and mtos tells you and
    keeps the old ones.

**What the keys answer, and what they don't.** Approving a command is something you should only
do once you've read it, so the keys are careful:
- Only a question under **"Bash command"** or **"PowerShell command"**, never a file edit, a web
  fetch or anything else.
- Only when the highlight is on **1. Yes**. The keys press Enter, which picks the highlighted
  answer, so if you've moved the highlight elsewhere they send nothing.
- Only a question that has been on screen for a moment (just over half a second). Keys pressed just as
  a new question appears don't approve something you haven't read; press again once you have. A
  question that was hidden (by a page, a zoomed pane or a minimized mtos) starts that moment again
  when it shows.
- **Which pane:** the one you last typed in, if it's asking. Otherwise, if exactly one pane is
  asking, that one. If several are, nothing is sent: click the one you mean, then press again.
- Only a pane you can see: not while a page covers the terminals, not behind a zoomed pane, and
  not with mtos minimized.
- Only a question still at the bottom of the screen. An old one with a PowerShell prompt under it
  doesn't count.

Each press says what it did in a short note at the bottom of mtos ("Approved in linter: npm run
lint", or why nothing was sent), and the pane it answered flashes green. Pressing twice can't answer
twice. The keys never reach the terminal itself.

The settings are kept in `settings.json`, in Electron's settings folder
(`%APPDATA%\agent-terminal`), next to the recent projects.

## How it behaves

- **Where panes start.** In the open project, or your home folder when none is open (above). A
  pane keeps working where it started when you open a different project.
- **Opening panes.** Smaller panes are named `Terminal 2`, `Terminal 3` and so on, using the lowest
  free number. The + button turns grey at 6.
- **Layout.** See *Layouts* below. The Proctor fills the window when it's alone.
- **Closing.** Closing a smaller pane (× or `exit`) ends its PowerShell and anything running in
  it, claude included. Closing a sub-agent's pane while it is still at work stops it (below).
  Closing the first pane (the Proctor, or Terminal 1) closes the window and every pane, and stops
  every sub-agent.
- **Resizing.** Every terminal is refitted, and its process told the new size, whenever its pane
  changes size.
- **Colours.** The focused pane has an orange edge, and the cursor is orange, like the logo's
  cursor bar. Each sub-agent gets the first free colour of six (blue, green, pink, violet, yellow,
  teal) on its tab, tag, border and cursor, so you can find it at a glance.
- **The keyboard stays put.** If a pane closes by itself (its PowerShell exits, or a sub-agent's
  pane ends) while you're typing in another, your typing stays where it was. Only when the pane
  you were in closes does the keyboard go to the Proctor. Clicking a pane's × counts as being in
  it, so that one goes to the Proctor too. Clicking the toolbar, the logo or the greyed-out +
  never moves the keyboard.
- **Links.** When a program prints a web link (as Claude Code does), hover over it to see where it
  goes, and **Ctrl+click** to open it in your default browser. A plain click does nothing, so a
  stray click can't open anything. Only `http` and `https` links open: never files or scripts.
- **The window only shows mtos.** Nothing can make it load another page: not a link, not a
  script, and not a file or link dragged onto it. Drops do nothing at all (the mouse shows "not
  allowed"), and no new windows open.

### Layouts

The five buttons left of **+** pick how the panes are arranged. **Ctrl+Shift+1** to **5** do the
same from the keyboard.

| Layout | Keys | What you get |
|---|---|---|
| **Auto** (the default) | Ctrl+Shift+1 | The Proctor on the left, the others in a grid on the right. The Proctor gives up room as panes open: 60% of the width with one other pane, 55% with two, 50% with three, 48% with four, 42% with five and 40% with six. |
| **Focus** | Ctrl+Shift+2 | The Proctor takes 70%. The others stack in one narrow column, so you can keep an eye on them. |
| **Columns** | Ctrl+Shift+3 | Every pane is a tall column, good for long output. The Proctor's column is twice as wide. Five or six other panes wrap into two rows. |
| **Rows** | Ctrl+Shift+4 | The Proctor across the top, the others in rows of up to three below it. Good for long lines. |
| **Grid** | Ctrl+Shift+5 | Every pane is the same size, the Proctor first. |

- **The divider.** In every layout but Grid, the Proctor's edge (right of it, or below it in
  Rows) is a handle: it turns orange under the mouse. Drag it to make the Proctor bigger or
  smaller, between 20% and 85% of the room. Double-click it to go back to the layout's own size.
  Each layout remembers its own drag. In Auto it's remembered as "this much bigger or smaller
  than normal", so the Proctor still shrinks as panes open.
- **Zoom.** Double-click a pane's title bar, click its □ button, or press **Ctrl+Shift+Enter**: that
  pane fills the window and the others are hidden (their programs keep running). Do it again to
  go back. Opening a new pane (or a sub-agent being approved) ends the zoom, so you see it.
- **Swap panes.** Drag a smaller pane's title bar onto another smaller pane: they change places.
  The Proctor stays where its layout puts it.
- **Remembered.** The layout and your divider drags are saved, and come back the next time you
  open mtos.
- **Only one resize per drag.** While you drag the divider, only the orange line moves. The panes
  resize once, when you let go. Programs like Claude Code redraw on every resize, so this stops
  them from flickering through dozens of sizes.

### Sub-agent requests

1. The Proctor writes a draft, `<project>/.agent-terminal/drafts/<something>.json`, with `name`,
   `task`, `folder`, `owns` (paths it will edit), `readOnly`, an optional `model` and an optional
   `check` (a command that must succeed, step 4). Then it runs
   `send-request.ps1` (its path is in `AGENT_TERMINAL_SEND`), which signs the draft with the
   Proctor's key and moves it to `requests/` as `{ body, nonce, sig }`. The key itself is never
   written down.
2. Once a second the app reads new requests, deleting each file as it reads it.
3. It checks:
   - the signature was made with the Proctor's key, and this request wasn't sent before;
   - `folder` and `owns` are inside the project;
   - no `owns` path overlaps a queued, running or still open sub-agent's;
   - there is room for a pane;
   - the name and task hold no control characters, and `model` is a plain model name;
   - `check`, if given, is one line of plain text (at most 500 characters), and the sub-agent isn't
     read-only (a check is a command, and read-only sub-agents run no commands);
   - the name, task, check, folder and paths hold no invisible or direction-changing characters (below).
4. If a check fails, it writes the reasons to `.agent-terminal/results/<same name>` and opens nothing.
5. If they all pass, an approval window opens over mtos (below). Enter, Esc and closing it all
   mean **Deny**.
6. Right after you click Approve, right before its PowerShell starts, and right before claude
   starts, its folder is looked at again (below). If it changed, nothing starts and you get a short
   message.
7. **Approve** opens a pane. At most **2** sub-agents run at once: a third one waits in its pane,
   **queued**, and starts by itself when a running one ends (step 4). Starting means a PowerShell running
   `powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File .agent-terminal\run-agent.ps1 -TaskFile <its task file>`.
   The script starts `claude <task> --permission-mode manual`, plus `--model <model>` if one was
   asked for, `--session-id <a new ID>` and `--append-system-prompt <the done instruction>`
   (speed updates, below), then the read-only flags (below) for read-only sub-agents, or the edit
   rules for the others. "Manual" is Claude Code's name for its normal mode, where it asks you
   before each command, and before each edit outside the sub-agent's own paths.
8. When it says it is done, mtos runs its **check** while its Claude Code stays open (speed updates,
   below). When claude exits, the script runs the check, if there is one and claude exited
   normally (step 4, below). Then the pane stays: a grey "-- agent ended (exit code N; check passed) --"
   line, then a normal PowerShell prompt. The pane keeps its slot until you type `exit` or click ×.
9. The result file says `denied` or `approved`, then `queued` (if it waits) and `running`, and at the
   end `passed`, `failed` or `stopped`, with the details below. Once its Claude Code has closed, its
   `owns` paths are free again. If the folder changed after you approved, it says `rejected` instead, with a reason
   starting "not started:".

### Status, Stop and checks (step 4)

**The badge.** Each sub-agent's title bar shows its status next to its name:

| Badge | Means |
|---|---|
| **queued** (grey) | Waiting for one of the 2 running sub-agents to end. It starts by itself. |
| **running** (blue) | Claude Code is working, or after it exits, its check is running. |
| **waiting for approval** (orange, and the pane's border turns orange) | Claude Code is asking you something in this pane, such as "Do you want to make this edit?". |
| **passed** (green) | It ended: Claude Code exited normally, and its check (if it had one) succeeded. |
| **passed · open** / **failed · open** | It said its task is done and its check ran; its Claude Code is still open, so you can keep talking to it. Stop closes it. |
| **failed** (red) | It ended without passing: Claude Code failed or didn't start, or its check failed or took too long. The pane says why. |
| **stopped** (grey) | You stopped it, closed its pane, or closed mtos. |

*Waiting for approval* is the one status mtos reads off the screen: about a tenth of a second after
a running sub-agent prints something, mtos looks at its visible lines for Claude Code's permission
question ("Do you want to …?") above a numbered list starting "1. Yes". As soon as the question
is gone, the badge says *running* again. Everything else comes from the app itself.

**Stop.** A **Stop** button sits on each queued or running sub-agent's title bar, and **Stop all**
in the toolbar (only there while something is queued or running). Stopping a queued sub-agent takes
it out of the queue, so it never starts. Stop all takes the queued ones out first, so none slips in
as the others end. Stopping a running one ends its **whole process tree**: its PowerShell, Claude
Code, and everything Claude Code or its check started (Windows' own `taskkill /T /F`). A plain
"close" would only end the PowerShell and could leave Claude Code's own helpers running. A stopped
pane stays, badge *stopped* and a grey "-- stopped --" line, so you can read what it did; × closes it.

**Checks.** A request can carry `"check": "npm test"`: one line that proves the work is done. When
Claude Code exits normally, `run-agent.ps1` runs it in Command Prompt (`cmd.exe`), from the
project's top folder, in the same pane, so you see its output. The sub-agent **passes only if the
check succeeds** (exit code 0), not just because Claude Code exited. If Claude Code failed, the check
is skipped. A check that runs longer than 10 minutes is ended, with everything it started, and
counts as failed. The approval window shows the check word for word, above the task, so you know
what will run.

**The summary.** When a sub-agent ends, mtos writes two things in `.agent-terminal/results/`:
- the result file (`<request>.json`), now with `status`, `why` (in plain words), Claude Code's
  `exitCode`, `check` (the command, its result, its exit code and its last 20 lines of output),
  `changes` and `summary`;
- `<request>.summary.md`, the same in a short page for the Proctor to read: the status and why,
  the check, and **what changed** in the sub-agent's own paths. That is git's list of new,
  changed and deleted files there, plus `git diff --stat` against the last commit. mtos also looks
  when the sub-agent starts: if its paths already had uncommitted changes then, the summary lists
  them separately, since they weren't its doing.

### Speed updates: edits up front, done, Reopen

These came from timing a real run (alarmMe), where the sub-agents' time went to 58 approval
prompts, finished agents sitting idle while marked running, and a closed pane starting over.

**Edits up front.** For each path in `owns`, mtos gives claude two allow rules,
`--allowedTools "Edit(//c/…/path)" "Edit(//c/…/path/**)"` (Claude Code's own rule form on
Windows; Edit rules cover Write too), and a deny rule for the project's `.agent-terminal` folder.
So edits inside its own paths go through without a question; every command, and any other edit,
still asks you. A path whose name holds a character Claude Code reads as a pattern (like
`copy (2)`) gets no rule, so its edits keep asking, and the approval window says which.
`permissions.ts` builds the rules.

**Done.** Every sub-agent is told (with `--append-system-prompt`) to end its last message with a
short summary and the line `[mtos: done]` when its task is finished. Claude Code writes each
conversation to a transcript file, and mtos knows which, because it picked the session ID. When
an assistant message that ended the turn finishes with that line, mtos runs the check itself
(the same command, from the project's top folder), writes the result and summary with the agent's
own words (`said`), and frees its place, so a queued sub-agent starts. Its Claude Code stays open
(`"claudeOpen": true`, badge *passed · open*): you can keep talking to it, and it keeps its paths
until it closes. If it does more and says done again, the result is rewritten. Stop, ×, switching
project or mode, and closing mtos close its Claude Code and keep the result. `transcript.ts` does
the reading.

**Reopen.** Each sub-agent gets a session ID when it first starts, kept in mtos's own data (never
in the project, where a sub-agent could change it). An ended pane shows **Reopen**: the same pane
starts `claude --resume <its session>`, so the conversation carries on, with the same folder, paths,
model and limits. The paths and folder are checked again first. The Proctor can do the same with a
request holding `"resume": "<earlier request name>"` and a new task; everything else comes from
mtos's record. `sessions.ts` keeps the record (the newest 200, about 300 bytes each).

**The approval window (review fix 4):** it used to be a Windows message box, which crammed
everything into one block of text. A long task pushed the folder and the paths off the bottom,
where you couldn't see them, and the box didn't scroll. Now it is a small window of mtos's own:
- **Works in**, **Will edit** and **Model** come first, at the top, and always stay in view.
- Below them, the task sits in its own box, exactly as the sub-agent gets it: the same characters,
  with line breaks and tabs kept, and long lines wrapped instead of cut off. The box scrolls when
  the task is long, and its heading says how many characters and lines it has.
- **Approve** stays greyed out until you've scrolled to the end of the task, so the last lines
  can't hide something you never saw. **Deny** holds the keyboard, and Enter and Esc both deny,
  so nothing is approved by a key pressed out of habit.
- The text goes in as plain text, never as web code, so nothing in a task can change the window.

**Invisible characters:** some Unicode characters don't show, or change how the text around them
shows. U+202E, for example, makes the rest of a line read right to left, so a window could show
`delete nothing` while the sub-agent reads something else. Zero-width spaces and joiners,
invisible "tag" letters, odd spaces that look normal, and line separators can do the same in
smaller ways. A request with any of them in its name, task, folder or paths is refused before you
see it, with the character's code and position, so the Proctor can send it again in plain text.
Ordinary letters from any language, accents and symbols are still fine.

**Why look at the folder again (review fix 5):** the checks run when the request arrives, but the
approval window may stay open for minutes. In that time, the folder could be swapped for a link
(a junction) that leads somewhere else, even outside the project, and the sub-agent would start
there. So the app notes which folder on disk it checked (its volume and file number), and looks
again right after you click Approve, and once more right before the PowerShell starts. Each time it
follows every link to the folder's real path. It refuses to start if the folder:
- no longer exists;
- now leads outside the project;
- now leads to a different place inside it;
- was deleted and made again under the same name (a different folder, so a different number).

The PowerShell then starts in that real, just-checked path. From that moment Windows itself guards
it: while a program runs in a folder, that folder, and every folder above it, can't be renamed or
deleted (tested: Windows refuses with "busy" and "not permitted"). That leaves a gap of a few
thousandths of a second, between the app's last look and PowerShell starting. So `run-agent.ps1`
takes one more look from inside the folder, right before it starts claude: it must be in exactly
the folder the app checked, with no link anywhere in its path. If not, claude never starts, the
pane says what changed, and the result says `rejected`.

**Why the key:** each pane's process gets its own random key and its role (`proctor`,
`terminal` or `subagent`) in `AGENT_TERMINAL_KEY` and `AGENT_TERMINAL_ROLE`. A request only counts
if it was signed with the Proctor's key. A sub-agent reading its own environment finds a different
key, so sub-agents can't make requests, even though they share the project folder and read the
same `CLAUDE.md`. Normal permission mode is the second guard: you see every command it tries to run,
and every edit outside its own paths. It can't edit mtos's folder in the project at all.

**Why sign instead of sending the key:** the request files sit in the project, where every
sub-agent works. When they held the key, a sub-agent could read a waiting file (it waits there
for as long as a dialog is open) and make its own requests. Now a file holds only a *signature*:
a code worked out from the key and that exact request. It proves the Proctor's key made it, but
it can't be turned back into the key, it doesn't fit any other request (change one letter and it
fails), and the same file is refused the second time, so a copy is useless too. That makes it
safe for anyone to read the requests folder. The other two ways out were weaker:
- *Moving requests out of the project* only hides them. A sub-agent's shell commands (once you
  approve them) can read any file you can, wherever it is.
- *Telling Claude Code not to let sub-agents read `.agent-terminal`* only blocks its file tools.
  A shell command like `Get-Content` walks straight past such a rule.

The key now exists only in the Proctor's own process, as before, and in `send-request.ps1` while it
signs. It changes every time mtos starts, so a key from an older transcript is worthless. One way
in is left: any program running as you could read the Proctor's process, which is review finding
2 and not fixed yet.

**What read-only means:** a read-only sub-agent gets `--restricted --strict-mcp-config --tools
Read,Glob,Grep --disallowedTools Bash,PowerShell,Edit,Write,NotebookEdit,WebFetch,WebSearch`:
- it has three tools, Read, Glob and Grep, which read and search files;
- `--restricted` also keeps those tools inside its own folder, and makes it skip your settings
  files, so allow rules and plugins in them don't apply to it;
- `--strict-mcp-config` with no MCP list means no MCP servers start, so no MCP tools;
- the deny list names the dangerous tools again, in case a future Claude Code version adds one to
  the default set.

In a real run (Haiku, 2026-12-12) it listed only Glob, Grep and Read, said it couldn't run a shell
command, `/mcp` showed no servers, and nothing but `claude.exe` ran under its pane.

**Why the task never touches a command line here:** Windows hands every program a single string
and lets the program split it into arguments. Windows PowerShell 5.1's `&` operator builds that
string wrongly when an argument contains quotes. In a test, a task like `a\" --model evil b`
reached the program as a real `--model evil` flag, and a task ending in `\` swallowed
`--permission-mode manual`. So:
- the PowerShell command line holds only the app's own paths;
- the task travels in a file, checked against a SHA-256 fingerprint the app gives the script;
- `run-agent.ps1` quotes each argument with the same tested rules as `commandline.ts`, and starts
  claude directly (no shell, no `Invoke-Expression`).

**Why `-ExecutionPolicy RemoteSigned`:** Windows' default script policy here is Restricted, which
refuses every `.ps1` file. The flag applies only to that one PowerShell process. Local scripts may
run, while scripts marked as downloaded stay blocked. Nothing in Windows' settings changes. matt
approved this on 2026-12-12.

**How the app knows claude ended:** the pane's process is PowerShell, which keeps running. So
when claude exits, `run-agent.ps1` prints a hidden escape sequence carrying claude's exit code and
a random code that only this pane's PowerShell knows. The script deletes that code from its
environment before starting claude, so claude can't fake the signal.

## What each file does

**package.json**: the project's ID card. Changed in step 4: Electron now starts at `launch.cjs`
instead of `dist/main.js`. **package-lock.json** (the exact reviewed list of 19 packages) and
**tsconfig.json** (the TypeScript settings) are unchanged: step 4 needed no new packages.

**launch.cjs** (new): the first file Electron runs. If any `.ts` file in `src/` is newer than its
built copy in `dist/`, it runs the TypeScript compiler that's already in `node_modules`, then starts
`dist/main.js`. If the build fails, a message shows the compiler's errors and offers to start the
last build instead. This is what lets the desktop shortcut work without VS Code or npm.

**.gitignore**: skips `node_modules/`, `dist/`, `*.lnk` and all of `playground/` (now only trial
copies of other projects).

**assets/** (new):
- `mtos-icon-final.svg` and `mtos-logo-final-dark.svg`: your logo files, unchanged.
- `icon.svg` and `wordmark.svg`: working copies of the icon and logo. They pin the text's width,
  so the orange bar stays in place when Windows draws the text in Consolas, because DejaVu Sans
  Mono isn't installed. `wordmark.svg` is also cropped to `> mtos` for the toolbar.
- `icon-small.svg`: the same design for 32 pixels and below. The `>` is a thick drawn chevron
  instead of a font glyph, so it stays sharp in title bars and small taskbar icons.
- `icon.ico` and `icon.png`: what Windows actually uses, because it can't use an SVG.
  - `icon.ico` holds 16 to 256 pixels: the shortcut, the window's title bar and the taskbar.
  - `icon.png` is 256 pixels.

**docs/screenshot.png** (new): the picture at the top of this README.

**scripts/make-icon.cjs** (new): redraws `assets/icon.ico` and `assets/icon.png` from the two icon
SVGs. Run it with `node_modules\.bin\electron scripts/make-icon.cjs`.

**scripts/make-shortcut.cjs** (new): makes `mtos.lnk` in a folder you name. It sets the target
(this project's Electron), the icon (`icon.ico`), and the app ID `mtos.agent-terminal`. main.ts
gives the window the same ID, so Windows shows it under the shortcut's icon and name, and a
pinned shortcut reopens the app. Git skips `*.lnk`: a shortcut holds this PC's own paths.

**src/main.ts**: the back office (Electron's *main process*), the only part with full access to your PC.
- New with the pin: it loads and saves the settings (`settings.ts`), checking every value the page
  sends. It keeps the window on top while pinned (setting it again whenever the window is brought
  back from the taskbar), and, when the approve keys should work anywhere, asks Windows for them
  (`globalShortcut`) and gives them back when mtos closes.
- New in step 5: the first pane starts at once, in your home folder, and the project can change
  while mtos runs. `updateGatekeeper()` runs the gatekeeper only in Proctor mode with a project
  open, and stops it otherwise. Opening another project or switching mode first lists what would
  end (`whatWouldEnd()`: sub-agents at work, and the programs running in the first pane, found with
  `Get-CimInstance`), asks with a Windows question, then stops those sub-agents (`endSubagents()`)
  and restarts only the first pane's PowerShell (`restartFirstPane()`), in the right folder and
  role. Each sub-agent remembers its own project, so its results always go there.
- New in step 5: the GitHub side of the Projects page. It runs `github.ts`, and owns every
  question before a push, a new repository or a clone, so the page can't skip them. Clone and open
  only clones repositories gh listed, into a new folder you picked.
- It keeps one PowerShell per pane. Each gets a random key and its role, and starts in the
  project (or your home folder); a sub-agent's starts in its requested folder.
- It finds `claude.exe` on PATH. Only a real `.exe` counts, because a `.cmd` would run through
  cmd.exe, where `&` and `|` are commands.
- It starts the gatekeeper. When you approve a request, it gives the page a *ticket*. The page
  hands the ticket back with a pane number. Only then does main.ts:
  - look at the folder again; if it changed, it writes `rejected`, removes the pane and tells
    you, and nothing runs;
  - rewrite `.agent-terminal\run-agent.ps1` from its own copy, so an edited copy never runs;
  - write the task to `.agent-terminal\tasks\<request>-<random>.json`;
  - start the PowerShell.

  The page never sees or chooses the command.
- New: it follows each sub-agent from start to end: queued (at most 2 run, the rest wait in order),
  running, then passed, failed or stopped. It tells the page each change, so the badge follows.
  Before starting one it notes what was already changed in its paths.
- New: Stop and Stop all. Stopping ends the sub-agent's whole process tree with `taskkill /T /F`;
  closing its pane while it runs, or closing mtos, does the same and counts as stopped.
- It watches each sub-agent's output for two hidden signals from `run-agent.ps1`: the check
  starting (from then on it keeps the output, for the summary) and the end (claude's exit code and
  the check's result). Then it decides passed or failed, frees the agent's paths, starts the next
  queued one, and writes the result file and the summary.
- It gives the window the mtos icon in its title bar, and (new) on the taskbar: the app ID and icon
  it sets are the shortcut's, so Windows shows the mtos icon and name however mtos was started,
  and pinning it pins mtos rather than Electron.
- It gives the Proctor's PowerShell the path of `send-request.ps1` in `AGENT_TERMINAL_SEND`.
- It keeps the window on mtos's own page: any attempt to go to another page is cancelled. A
  request to open a new window is always refused. If it was a web link, it goes to your default
  browser instead (Electron's `shell.openExternal`).

**src/run-agent.ps1** (new): the launcher each sub-agent's PowerShell runs. It:
1. reads the task file and checks its fingerprint;
2. takes the last look at its folder (above): exactly the folder the app checked, with no link in
   its path, or it stops there and claude never starts;
3. builds claude's argument list (task, `--permission-mode manual`, optional `--model`, then
   `--session-id <id>`, or `--resume <id>` with no task when you reopen it,
   `--append-system-prompt` with the done instruction, and the read-only flags or the edit rules);
4. quotes each argument itself and starts claude in the same console;
5. waits for claude to exit;
6. new: if the request has a check and claude exited normally, prints a hidden "check starting"
   signal and runs the check with `cmd.exe /d /s /c "<check>"` from the project's top folder (`/d`
   skips Command Prompt's AutoRun settings; `/s /c` runs the text between the outer quotes exactly
   as written). If the check outlives its time limit, it and everything it started are ended;
7. prints the "agent ended" line and the hidden signal, which now carries the check's result too:
   `passed`, `failed:<code>`, `timeout`, `skipped`, or `none` (it says `folder-changed` if step 2
   stopped it).

It is ASCII-only, because Windows PowerShell 5.1 misreads UTF-8 scripts that have no byte-order mark.

**src/settings.ts** (new): mtos's own settings (the pin, the approve keys, and where they work),
with no window code, so it can be tested on its own. `keyComboProblem()` says why keys can't be
used, or nothing if they can. `loadSettings()` reads `settings.json`, putting back the default for
any one setting that is missing or wrong. `saveSettings()` writes it to a temporary file first,
then swaps it in, so a crash never leaves half a file.

**src/github.ts** (new in step 5): everything that talks to git remotes and the GitHub CLI, with
no window code, so it can be tested on its own. `findGh()` finds `gh.exe`. `listRepos()` lists your
repositories and tells "not installed", "not signed in" and "failed" apart. `repoVisibility()`
asks GitHub whether a repository is private or public. `repoState()` reads a project's branch,
remotes, link to a remote branch and unpushed commits; `pushTarget()` works out where Push would
go. `pushBranch()`, `createRepo()` and `cloneRepo()` do the work, each only after main.ts has asked
you. Addresses are shown without any password or token they might hold, and a remote only counts as
GitHub when its address really is `github.com` (look-alikes such as `github.com.evil.example`
don't). gh always runs with prompts turned off, so it can never sit waiting for an answer.

**src/send-request.ps1** (new): the Proctor's send button. It reads the draft, refuses (and
deletes) one that holds a `key`, makes a random *nonce* (a one-time number), and signs the
nonce and the draft with HMAC-SHA256 and the Proctor's key. Then it writes `{ body, nonce, sig }`
to `requests/` in one go, and deletes the draft. It now also says where the summary will appear.
New in step 5: it tells three cases apart before anything else: not an mtos pane, not the Proctor
(including Terminal mode, where there is none), and no project open ("Open a project to use
sub-agents").
It stays in the app's folder, not the project's,
so no sub-agent can quietly change it. It runs with the same one-process `-ExecutionPolicy
RemoteSigned` flag as `run-agent.ps1`, and is ASCII-only for the same reason.

**src/requests.ts**: the gatekeeper. It reads request files, runs every check (collecting all the
reasons, so the Proctor can fix them in one go), asks you in the approval window, and writes results.
- It finds who signed a request by trying each open pane's key, and remembers every nonce, so a
  copied request is refused. A file holding a `key` is refused outright.
- Paths are resolved with links followed, so a junction can't point outside the project.
- Network paths (`\\server\share`) are refused without being touched.
- A folder overlaps everything inside it, compared without regard to letter case.
- The optional `model`, and no control characters in `name` or `task`. Those could hide terminal
  escape codes.
- New: no invisible or direction-changing characters in the name, task, folder or paths. The list
  is Unicode's "format" characters (direction controls, zero-width characters, the byte-order mark,
  soft hyphens, tag letters), unassigned and private-use characters, line and paragraph
  separators, every space but the plain one, and a handful of blank "fillers" and selectors.
- It remembers which folder on disk it checked, and `folderStillTheSame()` checks it again
  after Approve. main.ts calls the same check right before the start.
- New in step 4: the optional `check` field. And a third sub-agent is no longer refused: it is
  approved and waits in the queue. Paths held by queued sub-agents count as taken.
- New in step 5: `startGatekeeper()` hands back a stop function, so main.ts can stop reading a
  project's requests when another project opens or Terminal mode is turned on.

**src/git.ts** (new): finds programs on PATH (`claude.exe`, `git.exe`) and runs git. It starts
git.exe directly, never through a shell, with settings that keep it harmless: a repository's own
settings can't make it run a "file system monitor" program, looking never locks the repository (so
it can't get in a sub-agent's way), and git never stops to ask for a password.

**src/projects.ts** (new): the start screen's logic, with no window code, so it can be tested on
its own. `inspectProject()` checks a folder (exists, not a network folder, a git repository that
doesn't ignore it) and sees whether its `CLAUDE.md` has the current rules. `initRepo()` runs `git
init`. `applyRules()` writes or adds the rules (an existing `CLAUDE.md` only when you said yes,
keeping its line endings). `excludeAppFolder()` adds `.agent-terminal/` to `.git/info/exclude`.
`loadRecents()` and `rememberProject()` keep the recent list.

**src/summary.ts** (new): what a sub-agent changed and the summary. `changesIn()` asks git for the
status of the sub-agent's paths only (each path is passed to git as a literal name, so brackets
or stars in a file name aren't read as patterns), plus `git diff --stat` against the last commit.
`plainTail()` turns a check's raw terminal output into plain text: colours and cursor codes
removed, and a line a progress bar rewrote in place kept only in its last version. `writeSummary()`
writes `<request>.summary.md`.

**src/permissions.ts** (speed updates): turns a sub-agent's owned paths into Claude Code Edit allow
rules, and mtos's folder into a deny rule. Paths it can't write safely as a rule are left out (their
edits keep asking).

**src/sessions.ts** (speed updates): mtos's record of each sub-agent's Claude Code session, in its
own data folder: which project and request, the session ID, folder, paths, model and check. Reopen
and `"resume"` requests read it.

**src/transcript.ts** (speed updates): the done instruction, and the watcher that reads a sub-agent's
transcript as it grows and reports each turn that ends with `[mtos: done]` (once per message, never
its helper agents' lines or lines from before it started).

**src/proctor-rules.md** (new, replaces `playground/CLAUDE.md`): the Proctor's instructions, which
mtos copies into each project's `CLAUDE.md`. They start with a role check, because sub-agents work
in the same folder and read the same file, and must not make requests. Then: never print or copy
the key; how to write a draft and send it; the fields (now with `check`); the checks; and the
result statuses, now including queued, running, passed, failed and stopped, the result's new
details and the summary file. It tells the Proctor to read the summary and look at the changes
itself before saying the work is done: a passing check only means the command succeeded.

**src/approval.ts**: opens the approval window over mtos and waits for your answer. The window
can't leave its page, has no Node access, and only its own page can answer: an answer from anywhere
else is ignored. Closing it, or closing mtos, counts as Deny. It also shows the short "not
started" message when a folder changed after you approved.

**src/approve.html**, **src/approve.css**, **src/approve.ts**: the approval window's page, its
look (the mtos colours, solid greys only, scroll bars that always show) and its script. The script
fills in the request as plain text, unlocks Approve once you've scrolled to the end, and makes
Enter and Esc deny. New in step 4: a **Check** row under "Will edit", showing the check command
word for word, or "None: it passes when Claude Code exits normally."

**src/approve-preload.ts**: the approval window's bridge. It gives that page two functions:
one to receive the request, one to answer. Nothing else.

**src/commandline.ts**: turns an argument list into the single string Windows hands to a program,
quoting each argument so the program gets back exactly the original list. It now quotes
PowerShell's arguments, which are only the app's own paths. node-pty's own converter is skipped
because it mis-splits arguments that already start and end with a quote.

**src/preload.ts**: the bridge. It hands the page `window.shells` for the panes (with `stop(id)`,
`stopAll()`, `onAgentStatus(…)` and, new, `onReset(…)` for a restarted first pane),
`window.projects` for the Projects page (`info()`, which replaced `startInfo()`, `choose()`,
`check(folder)`, `gitInit(folder)` and `open(folder, addRules)`), and, new in step 5,
`window.github` (`repos()`, `clone(name)`, `status()`, `push(remote)`, `create(name, visibility)`)
and `window.mtosMode.set(mode)`. None of them can push or create anything by itself: main.ts asks
you first. New with the pin: `window.mtosSettings` (`get()`, `set(changes)`, and `onApproveKey(…)`
for keys pressed in another program).

**src/renderer.ts**: the screen.
- The mtos terminal colours (`#0a0a0a` background, `#ededed` text, `#ff5a1f` cursor).
- New in step 5: the Projects page, which replaced the start screen. The house opens and closes it
  without touching the panes, and gives the keyboard back to the pane you were in. Recent projects
  work as before (the folder picker, what's wrong with a folder, the git init button, the question
  about an existing `CLAUDE.md`). My GitHub repos lists, filters and clones, or shows the command
  that fixes gh. Upload to GitHub shows the remotes and unpushed commits, with Push and Create.
  While a step runs, every button on the page waits, so nothing is clicked twice.
- New in step 5: the Proctor | Terminal switch. It renames the first pane (Proctor or Terminal 1),
  and remembers the mode.
- New with the pin: the pin and the Settings page, choosing new keys (it reads where a key sits on
  the keyboard, so a keyboard layout can't change it), and the approve keys. It looks at every pane's
  screen shortly after its output settles, notes when a command question appeared, and, when you
  press the keys, checks every rule above before it sends Enter. It joins lines the terminal
  wrapped in a narrow pane, so a long PowerShell prompt or question still reads whole (the "waiting
  for approval" badge uses the same reading).
- Picks each sub-agent's colour, and mixes a dark solid tint of it for the tab.
- New: each sub-agent's badge and Stop button, and Stop all. It shows the status main.ts sends,
  and watches a running sub-agent's screen for Claude Code's permission question ("waiting for
  approval"). When a sub-agent ends, its tag turns grey and the pane stays as a working
  PowerShell. A stopped sub-agent's pane stays even after its PowerShell is gone.
- The layouts. Every pane sits in one CSS grid, and a layout is only a recipe for that grid: how
  many rows and columns, how big the Proctor's share is, and which cell each pane takes.
  `applyLayout()` runs the recipe whenever something changes. Changing layout never moves a pane's
  element on the page, so its terminal and its PowerShell carry on untouched. Each terminal
  notices its new size by itself and tells its PowerShell.
- The divider, zoom and swapping, and the app's keys: Ctrl+Shift+T, 1 to 5, and Enter. They're
  caught before the terminal sees them, so they never reach PowerShell or Claude Code.
- Saves the layout in the window's own storage (`localStorage`). A saved value that looks wrong
  is ignored.
- Web links: Ctrl+click asks for a new window with the link, which main.ts turns into your browser.
- Cancels every drag-and-drop on the window before any pane sees it.
- Keyboard: a closing pane hands the keyboard to the Proctor only if it had it. Presses anywhere
  on the toolbar are cancelled (a button's click still works), so the toolbar never takes it.

**src/index.html**, **src/styles.css**: the page's skeleton and its look: the house, the logo, the
project's name (or the Open a project to use sub-agents button), the Proctor | Terminal switch, Stop
all, the layout buttons, the pin and the gear in the toolbar, the Settings page, the short note at
the bottom, the green flash on an approved pane, the Projects page (three cards side by side, or stacked
when the window is narrow, with Private in blue and Public in green), the orange focus edge, the
per-agent colours, the status badges (each status its own pair of solid colours), the divider. Each layout
button is a tiny drawing of its layout, in two solid greys (orange for the one in use). When a
title bar runs short of room, the tag shrinks before the name does. Every grey is a solid colour.
The greyed-out + lets clicks fall through to the toolbar: a disabled button swallows them, so the
toolbar could not cancel them and the keyboard was lost.

**dist/**: the translated JavaScript that actually runs. `npm start` makes it, and git doesn't save it.

## The trip one key press takes

You press `d` in Terminal 3. Its xterm.js terminal calls `window.shells.write(4, 'd')`, where 4 is
that pane's number. The bridge sends `shell:input` to main.ts, which writes `d` into pane 4's
process. The echo comes back as `shell:output` for pane 4 and is drawn in pane 4's terminal.

## The trip one sub-agent request takes

1. The Proctor's Claude writes `drafts/fix-1.json` (with `"check": "npm test"`) and runs
   `send-request.ps1 -Name fix-1`, which writes the signed `requests/fix-1.json`.
2. Within a second, requests.ts reads and deletes it, checks the signature, and the other checks
   pass. The approval window opens; you scroll through the task and click Approve. The folder is
   still the one it checked.
3. main.ts stores the request under a random ticket and sends the page `agent:open`.
4. renderer.ts makes a pane in the next free colour and calls `startAgent(5, ticket, cols, rows)`.
5. main.ts swaps the ticket for the request. If 2 sub-agents are running, it queues it (badge
   *queued*) and waits. Otherwise it notes what's already changed in its paths, checks the folder
   once more, and writes run-agent.ps1 and the task file (with the folder and the check). It
   starts PowerShell in the folder's real path, with role `subagent`, its own key, and three
   secrets for the script: claude's path, the task's fingerprint and the end code. Badge: *running*.
6. run-agent.ps1 checks the task file, removes those secrets from its environment, takes its own
   last look at the folder, and starts claude with the quoted argument list.
7. You work with claude in the pane; when it asks permission, the badge says *waiting for
   approval*. When it ends a message with `[mtos: done]`, main.ts runs `npm test` itself and writes
   the result (badge *passed · open*); its slot goes to the next queued one. When claude exits
   normally, the script runs `npm test` in the same pane, then prints "agent ended" and the hidden
   signal with both results.
8. main.ts sees the signal: passed if claude exited with 0 and `npm test` succeeded, failed if not.
   It frees the paths, starts the next queued sub-agent, and writes the result file and
   `fix-1.summary.md` (what changed, from git). The pane carries on as PowerShell.
