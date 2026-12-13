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
- **Layouts (now):** five layouts in the toolbar. In the default one, the Proctor gives up room as
  more panes open. You can also drag the Proctor's edge, make any pane fill the window, and drag
  panes to swap places.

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

1. The Proctor writes `playground/.agent-terminal/requests/<something>.json` with `name`, `task`,
   `folder`, `owns` (paths it will edit), `readOnly`, an optional `model`, and `key`.
2. Once a second the app reads new requests, deleting each file as it reads it.
3. It checks:
   - the key is the Proctor's;
   - `folder` and `owns` are inside the project;
   - no `owns` path overlaps a running sub-agent's;
   - at most 2 sub-agents are running;
   - there is room for a pane;
   - the name and task hold no control characters, and `model` is a plain model name.
4. If a check fails, it writes the reasons to `.agent-terminal/results/<same name>` and opens nothing.
5. If they all pass, you get a dialog with the task, the paths and the model. Enter and Esc both
   mean **Deny**.
6. **Approve** opens a pane running
   `powershell.exe -NoLogo -NoExit -ExecutionPolicy RemoteSigned -File .agent-terminal\run-agent.ps1 -TaskFile <its task file>`.
   The script starts `claude <task> --permission-mode manual`, plus `--model <model>` if one was
   asked for, and `--disallowedTools Edit,Write,NotebookEdit` for read-only sub-agents. "Manual"
   is Claude Code's name for its normal mode, where it asks you before each edit or command.
7. When claude exits, the pane stays: a grey "-- agent ended (exit code N) --" line, then a normal
   PowerShell prompt. The tag turns grey ("ended", or "ended · failed"). The pane keeps its slot
   until you type `exit` or click ×.
8. The result file says `denied` or `approved`, and later `ended` with claude's `exitCode`. From
   then on, its `owns` paths are free again.

**Why the key:** each pane's process gets its own random key and its role (`proctor`,
`terminal` or `subagent`) in `AGENT_TERMINAL_KEY` and `AGENT_TERMINAL_ROLE`. A request only counts
if it carries the Proctor's key. A sub-agent reading its own environment finds a different key,
so sub-agents can't make requests, even though they share the project folder and read the same
`CLAUDE.md`. This stops accidents and instruction-following, not a program determined to break in.
Normal permission mode is the second guard: you see every file it tries to write.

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
  - rewrite `.agent-terminal\run-agent.ps1` from its own copy, so an edited copy never runs;
  - write the task to `.agent-terminal\tasks\<request>-<random>.json`;
  - start the PowerShell.

  The page never sees or chooses the command.
- It watches each sub-agent's output for the "claude ended" signal, then writes `ended` to the
  result file and frees the agent's paths. On quit, it ends every process.

**src/run-agent.ps1** (new): the launcher each sub-agent's PowerShell runs. It:
1. reads the task file and checks its fingerprint;
2. builds claude's argument list (task, `--permission-mode manual`, optional `--model`, the
   read-only flag);
3. quotes each argument itself and starts claude in the same console;
4. waits for claude to exit;
5. prints the "agent ended" line and the hidden signal.

It is ASCII-only, because Windows PowerShell 5.1 misreads UTF-8 scripts that have no byte-order mark.

**src/requests.ts**: the gatekeeper. It reads request files, runs every check (collecting all the
reasons, so the Proctor can fix them in one go), shows the confirm dialog, and writes results.
- Paths are resolved with links followed, so a junction can't point outside the project.
- Network paths (`\\server\share`) are refused without being touched.
- A folder overlaps everything inside it, compared without regard to letter case.
- New: the optional `model`, and no control characters in `name` or `task`. Those could hide
  terminal escape codes.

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

**src/index.html**, **src/styles.css**: the page's skeleton and its look: the logo and the layout
buttons in the toolbar, the orange focus edge, the per-agent colours, the divider. Each layout
button is a tiny drawing of its layout, in two solid greys (orange for the one in use). When a
title bar runs short of room, the tag shrinks before the name does. Every grey is a solid colour.

**playground/CLAUDE.md**: tells the Proctor how to make requests: the fields (now with `model`),
the checks and the result statuses. It starts with a role check, because sub-agents work in the
same folder, read this file too, and must not make requests.

**dist/**: the translated JavaScript that actually runs. `npm start` makes it, and git doesn't save it.

## The trip one key press takes

You press `d` in Terminal 3. Its xterm.js terminal calls `window.shells.write(4, 'd')`, where 4 is
that pane's number. The bridge sends `shell:input` to main.ts, which writes `d` into pane 4's
process. The echo comes back as `shell:output` for pane 4 and is drawn in pane 4's terminal.

## The trip one sub-agent request takes

1. The Proctor's Claude writes `requests/fix-1.json`.
2. Within a second, requests.ts reads and deletes it, and the checks pass. You click Approve.
3. main.ts stores the request under a random ticket and sends the page `agent:open`.
4. renderer.ts makes a pane in the next free colour and calls `startAgent(5, ticket, cols, rows)`.
5. main.ts swaps the ticket for the request and writes run-agent.ps1 and the task file. It starts
   PowerShell in the requested folder, with role `subagent`, its own key, and three secrets for
   the script: claude's path, the task's fingerprint and the end code.
6. run-agent.ps1 checks the task file, removes those secrets from its environment, and starts
   claude with the quoted argument list.
7. You work with claude in the pane. When it exits, the script prints "agent ended" and the
   hidden signal.
8. main.ts sees the signal and writes `ended`, freeing the paths. The pane carries on as PowerShell.
