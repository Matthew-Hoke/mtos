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
- **Review fixes (now):** the Proctor's key is never written into any file: requests are *signed*.
  Read-only sub-agents can only read and search. Web links open in your browser, never inside
  mtos, and nothing can make the window load another page. A pane closing on its own, or a click
  on the toolbar, no longer takes the keyboard from the terminal you're typing in.

## Run it

Double-click the **mtos** shortcut on the Desktop. Or, from a terminal in this folder:

```
npm start
```

The shortcut starts Electron on this folder directly: no console window and no npm. It runs the
built code in `dist/`, so after changing the code, run `npm run build` (or `npm start` once). To
make another shortcut:

```
node_modules\.bin\electron scripts/make-shortcut.cjs <folder to put it in>
```

If you use `npm start`, run it from a normal terminal, such as VS Code's. Started from inside a
Claude Code session, that session's settings leak into every pane. The shortcut always starts
clean.

To try sub-agents, type `claude` in the Proctor pane and ask it to hand a task to a sub-agent.
It learns how from `playground/CLAUDE.md`.

## How it behaves

- **The project.** Every pane starts in `playground/`, the project the Proctor and its sub-agents
  work in. Git keeps only its `CLAUDE.md`; everything else in it is scratch work.
- **Opening panes.** Smaller panes are named `Terminal 2`, `Terminal 3` and so on, using the lowest
  free number. The + button turns grey at 6.
- **Layout.** See *Layouts* below. The Proctor fills the window when it's alone.
- **Closing.** Closing a smaller pane (× or `exit`) ends its PowerShell and anything running in
  it, claude included. Closing the Proctor closes the window and every pane.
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

1. The Proctor writes a draft, `playground/.agent-terminal/drafts/<something>.json`, with `name`,
   `task`, `folder`, `owns` (paths it will edit), `readOnly` and an optional `model`. Then it runs
   `send-request.ps1` (its path is in `AGENT_TERMINAL_SEND`), which signs the draft with the
   Proctor's key and moves it to `requests/` as `{ body, nonce, sig }`. The key itself is never
   written down.
2. Once a second the app reads new requests, deleting each file as it reads it.
3. It checks:
   - the signature was made with the Proctor's key, and this request wasn't sent before;
   - `folder` and `owns` are inside the project;
   - no `owns` path overlaps a running sub-agent's;
   - at most 2 sub-agents are running;
   - there is room for a pane;
   - the name and task hold no control characters, and `model` is a plain model name;
   - the name, task, folder and paths hold no invisible or direction-changing characters (below).
4. If a check fails, it writes the reasons to `.agent-terminal/results/<same name>` and opens nothing.
5. If they all pass, an approval window opens over mtos (below). Enter, Esc and closing it all
   mean **Deny**.
6. Right after you click Approve, right before its PowerShell starts, and right before claude
   starts, its folder is looked at again (below). If it changed, nothing starts and you get a short
   message.
7. **Approve** opens a pane running
   `powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File .agent-terminal\run-agent.ps1 -TaskFile <its task file>`.
   The script starts `claude <task> --permission-mode manual`, plus `--model <model>` if one was
   asked for, and the read-only flags (below) for read-only sub-agents. "Manual" is Claude Code's
   name for its normal mode, where it asks you before each edit or command.
8. When claude exits, the pane stays: a grey "-- agent ended (exit code N) --" line, then a normal
   PowerShell prompt. The tag turns grey ("ended", or "ended · failed"). The pane keeps its slot
   until you type `exit` or click ×.
9. The result file says `denied` or `approved`, and later `ended` with claude's `exitCode`. From
   then on, its `owns` paths are free again. If the folder changed after you approved, `approved`
   is followed by `rejected`, with a reason starting "not started:".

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
same `CLAUDE.md`. Normal permission mode is the second guard: you see every file it tries to write.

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

**package.json**, **package-lock.json**, **tsconfig.json**: unchanged. They hold the project's
ID card, the exact reviewed list of 19 packages, and the TypeScript settings.

**.gitignore**: skips `node_modules/`, `dist/`, and everything in `playground/` except its `CLAUDE.md`.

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
- It keeps one PowerShell per pane. Each gets a random key and its role, and starts in
  `playground/`; a sub-agent's starts in its requested folder.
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
- It watches each sub-agent's output for the "claude ended" signal, then writes `ended` to the
  result file and frees the agent's paths. On quit, it ends every process.
- It gives the Proctor's PowerShell the path of `send-request.ps1` in `AGENT_TERMINAL_SEND`.
- It keeps the window on mtos's own page: any attempt to go to another page is cancelled. A
  request to open a new window is always refused. If it was a web link, it goes to your default
  browser instead (Electron's `shell.openExternal`).

**src/run-agent.ps1** (new): the launcher each sub-agent's PowerShell runs. It:
1. reads the task file and checks its fingerprint;
2. takes the last look at its folder (above): exactly the folder the app checked, with no link in
   its path, or it stops there and claude never starts;
3. builds claude's argument list (task, `--permission-mode manual`, optional `--model`, the
   read-only flags);
4. quotes each argument itself and starts claude in the same console;
5. waits for claude to exit;
6. prints the "agent ended" line and the hidden signal (which says `folder-changed` if step 2
   stopped it).

It is ASCII-only, because Windows PowerShell 5.1 misreads UTF-8 scripts that have no byte-order mark.

**src/send-request.ps1** (new): the Proctor's send button. It reads the draft, refuses (and
deletes) one that holds a `key`, makes a random *nonce* (a one-time number), and signs the
nonce and the draft with HMAC-SHA256 and the Proctor's key. Then it writes `{ body, nonce, sig }`
to `requests/` in one go, and deletes the draft. It stays in the app's folder, not the project's,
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
- New: it remembers which folder on disk it checked, and `folderStillTheSame()` checks it again
  after Approve. main.ts calls the same check right before the start.

**src/approval.ts** (new): opens the approval window over mtos and waits for your answer. The window
can't leave its page, has no Node access, and only its own page can answer: an answer from anywhere
else is ignored. Closing it, or closing mtos, counts as Deny. It also shows the short "not
started" message when a folder changed after you approved.

**src/approve.html**, **src/approve.css**, **src/approve.ts** (new): the approval window's page, its
look (the mtos colours, solid greys only, scroll bars that always show) and its script. The script
fills in the request as plain text, unlocks Approve once you've scrolled to the end, and makes
Enter and Esc deny.

**src/approve-preload.ts** (new): the approval window's bridge. It gives that page two functions:
one to receive the request, one to answer. Nothing else.

**src/commandline.ts**: turns an argument list into the single string Windows hands to a program,
quoting each argument so the program gets back exactly the original list. It now quotes
PowerShell's arguments, which are only the app's own paths. node-pty's own converter is skipped
because it mis-splits arguments that already start and end with a quote.

**src/preload.ts**: the bridge. It hands the page nine functions as `window.shells`. The new one
is `onAgentEnded(…)`.

**src/renderer.ts**: the screen.
- The mtos terminal colours (`#0a0a0a` background, `#ededed` text, `#ff5a1f` cursor).
- Picks each sub-agent's colour, and mixes a dark solid tint of it for the tab.
- When a sub-agent ends, turns its tag grey and keeps the pane as a working PowerShell.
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

**src/index.html**, **src/styles.css**: the page's skeleton and its look: the logo and the layout
buttons in the toolbar, the orange focus edge, the per-agent colours, the divider. Each layout
button is a tiny drawing of its layout, in two solid greys (orange for the one in use). When a
title bar runs short of room, the tag shrinks before the name does. Every grey is a solid colour.
The greyed-out + lets clicks fall through to the toolbar: a disabled button swallows them, so the
toolbar could not cancel them and the keyboard was lost.

**playground/CLAUDE.md**: tells the Proctor how to make requests: write a draft, then send it with
`send-request.ps1`; the fields, the checks and the result statuses. It says never to print or copy
the key. It starts with a role check, because sub-agents work in the same folder, read this file
too, and must not make requests.

**dist/**: the translated JavaScript that actually runs. `npm start` makes it, and git doesn't save it.

## The trip one key press takes

You press `d` in Terminal 3. Its xterm.js terminal calls `window.shells.write(4, 'd')`, where 4 is
that pane's number. The bridge sends `shell:input` to main.ts, which writes `d` into pane 4's
process. The echo comes back as `shell:output` for pane 4 and is drawn in pane 4's terminal.

## The trip one sub-agent request takes

1. The Proctor's Claude writes `drafts/fix-1.json` and runs `send-request.ps1 -Name fix-1`, which
   writes the signed `requests/fix-1.json`.
2. Within a second, requests.ts reads and deletes it, checks the signature, and the other checks
   pass. The approval window opens; you scroll through the task and click Approve. The folder is
   still the one it checked.
3. main.ts stores the request under a random ticket and sends the page `agent:open`.
4. renderer.ts makes a pane in the next free colour and calls `startAgent(5, ticket, cols, rows)`.
5. main.ts swaps the ticket for the request, checks the folder once more, and writes run-agent.ps1
   and the task file (which now also names the folder). It starts PowerShell in the folder's real path, with role `subagent`, its own key, and three secrets for
   the script: claude's path, the task's fingerprint and the end code.
6. run-agent.ps1 checks the task file, removes those secrets from its environment, takes its own
   last look at the folder, and starts claude with the quoted argument list.
7. You work with claude in the pane. When it exits, the script prints "agent ended" and the
   hidden signal.
8. main.ts sees the signal and writes `ended`, freeing the paths. The pane carries on as PowerShell.
