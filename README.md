# agent-terminal

A Windows desktop app that runs real PowerShell terminals in panes, and lets a "Proctor" agent ask
for sub-agents. Built one step at a time.

- **Step 1:** one window with one PowerShell. Typing, colors, resizing and Ctrl+C work, and
  closing the window ends PowerShell.
- **Step 2:** the first terminal is the **Proctor**, always the largest pane, on the left. The
  **+** button or **Ctrl+Shift+T** opens more terminals as smaller panes, in a grid on the right
  (up to 6). Each pane has a title bar with its name and a close button.
- **Step 3 (now):** the Proctor can request **sub-agents** by writing JSON files. The app checks
  each request, asks you to approve it, and only then opens a pane running Claude Code with the
  task as its prompt.

## Run it

```
npm start
```

Start it from a normal terminal, such as VS Code's. If you start it from inside a Claude Code
session, that session's settings leak into every pane.

To try step 3, type `claude` in the Proctor pane and ask it to hand a task to a sub-agent. It
learns how from `playground/CLAUDE.md`.

## How it behaves

- **The project.** Every pane starts in `playground/`, the project the Proctor and its sub-agents
  work in. Git keeps only its `CLAUDE.md`; everything else in it is scratch work.
- **Opening panes.** Smaller panes are named `Terminal 2`, `Terminal 3` and so on, using the lowest
  free number. The + button turns grey at 6.
- **Layout.** One smaller pane fills the right column, two stack, three or four make a 2×2, and
  five or six make three rows of two. The Proctor takes 60% of the width, or all of it when alone.
- **Closing.** Closing a smaller pane (× or `exit`) ends its process. Closing the Proctor closes
  the window and every pane.
- **Resizing.** Every terminal is refitted, and its process told the new size, whenever its pane
  changes size.

### Sub-agent requests (step 3)

1. The Proctor writes `playground/.agent-terminal/requests/<something>.json` with `name`, `task`,
   `folder`, `owns` (paths it will edit), `readOnly`, and `key`.
2. Once a second the app reads new requests, deleting each file as it reads it.
3. It checks:
   - the key is the Proctor's;
   - `folder` and `owns` are inside the project;
   - no `owns` path overlaps a running sub-agent's;
   - at most 2 sub-agents are running;
   - there is room for a pane.
4. If a check fails, it writes the reasons to `.agent-terminal/results/<same name>` and opens nothing.
5. If they all pass, you get a dialog with the task and the paths. Enter and Esc both mean
   **Deny**. Only **Approve** opens a pane running
   `claude <task> --permission-mode manual`. "Manual" is Claude Code's normal mode, where it asks
   you before each edit or command. Read-only sub-agents also get
   `--disallowedTools Edit,Write,NotebookEdit`.
6. The result file then says `denied`, `approved`, and later `ended` when the sub-agent's process stops.

**Why the key:** each pane's process gets its own random key and its role (`proctor`,
`terminal` or `subagent`) in `AGENT_TERMINAL_KEY` and `AGENT_TERMINAL_ROLE`. A request only counts
if it carries the Proctor's key. A sub-agent reading its own environment finds a different key,
so sub-agents can't make requests, even though they share the project folder and read the same
`CLAUDE.md`. This stops accidents and instruction-following, not a program determined to break in.
Normal permission mode is the second guard: you see every file it tries to write.

## What each file does

**package.json**, **package-lock.json**, **tsconfig.json**: unchanged in step 3. They hold the
project's ID card, the exact reviewed list of 19 packages, and the TypeScript settings.

**.gitignore**: skips `node_modules/`, `dist/`, and everything in `playground/` except its `CLAUDE.md`.

**src/main.ts**: the back office (Electron's *main process*), the only part with full access to your PC.
- It keeps one process per pane: PowerShell for the Proctor and terminals, `claude.exe` for sub-agents.
- Each process gets a random key and its role, and starts in `playground/`; a sub-agent starts in
  its requested folder.
- It finds `claude.exe` on PATH. Only a real `.exe` counts, because a `.cmd` would run through
  cmd.exe, where `&` and `|` are commands.
- It starts the gatekeeper. When you approve a request, it gives the page a *ticket*. The page
  hands the ticket back with a pane number, and only then does main.ts start claude. The page
  never sees or chooses the command.
- When a sub-agent ends, it writes `ended` to its result file. On quit, it ends every process.

**src/requests.ts** (new): the gatekeeper. It reads request files, runs every check (collecting
all the reasons, so the Proctor can fix them in one go), shows the confirm dialog, and writes
results.
- Paths are resolved with links followed, so a junction can't point outside the project.
- Network paths (`\\server\share`) are refused without being touched.
- A folder overlaps everything inside it, compared without regard to letter case.

**src/commandline.ts** (new): turns the argument list `[task, '--permission-mode', 'manual']` into
the single string Windows hands to a program. It quotes every argument so the program gets back
exactly the original list, whatever the task contains: quotes, `&`, `|`, `$()`, or text that looks
like `--a-flag`. No shell reads this string. node-pty's own converter is skipped because it
mis-splits arguments that already start and end with a quote.

**src/preload.ts**: the bridge. It now hands the page eight functions as `window.shells`. The new
ones are `startAgent(id, ticket, …)` and `onAgentApproved(…)`.

**src/renderer.ts**: the screen. When a sub-agent is approved, it opens a pane named after it with
a purple "sub-agent" tag ("sub-agent · read-only" when read-only), and starts it with the ticket.

**src/index.html**, **src/styles.css**: the page's skeleton and its look. The only new style is
the purple tag.

**playground/CLAUDE.md** (new): tells the Proctor how to make requests: the fields, the checks and
the result statuses. It starts with a role check, because sub-agents work in the same folder,
read this file too, and must not make requests.

**dist/**: the translated JavaScript that actually runs. `npm start` makes it, and git doesn't save it.

## The trip one key press takes

You press `d` in Terminal 3. Its xterm.js terminal calls `window.shells.write(4, 'd')`, where 4 is
that pane's number. The bridge sends `shell:input` to main.ts, which writes `d` into pane 4's
process. The echo comes back as `shell:output` for pane 4 and is drawn in pane 4's terminal.

## The trip one sub-agent request takes

The Proctor's Claude writes `requests/fix-1.json`. Within a second, requests.ts reads and deletes it,
and the checks pass. You click Approve in the dialog. main.ts stores the request under a random
ticket and sends the page `agent:open` with that ticket. renderer.ts makes a pane and calls
`startAgent(5, ticket, cols, rows)`. main.ts swaps the ticket for the stored request and starts
`claude.exe` with the quoted argument list, in the requested folder, with role `subagent` and its
own key. The result file says `approved`, and later `ended`.
