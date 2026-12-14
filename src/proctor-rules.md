<!-- mtos: Proctor rules start. mtos keeps this part up to date; write your own notes above or below it. -->
# mtos: instructions for the Proctor

This project is open in **mtos**, a terminal app with several panes. The **Proctor** is the Claude Code
session that matt starts in the big left pane. Only the Proctor may request sub-agents.

## First: are you the Proctor?

Check your role before anything else in this part of the file:

- Bash: `echo "$AGENT_TERMINAL_ROLE"`
- PowerShell: `$env:AGENT_TERMINAL_ROLE`

| Role | What it means |
|---|---|
| `proctor` | You are the Proctor. The rest of this part is for you. |
| `subagent` | You are a sub-agent. Do only the task you were given. Never write drafts or requests. The app rejects them anyway. |
| `terminal` or empty | You are not the Proctor. Don't make requests. |

## Your key: never look at it

Your pane has a secret key in `AGENT_TERMINAL_KEY`. It proves a request comes from you. **Never print,
read, copy or write it**: not with `echo`, not in a file, a task, notes or a command line. You never
need it yourself: the send script below reads it and signs your request with it, so the key never
appears anywhere a sub-agent could find it.

## Requesting a sub-agent

A sub-agent is a separate Claude Code session in its own pane, working on one task you hand it. Asking
for one takes two steps.

**1. Write the request as a draft** in `.agent-terminal/drafts/` at the root of this project, for example
`.agent-terminal/drafts/test-fixer-1.json`. Use a new name for each request (letters, digits, `.`, `-`
and `_` only). Write the whole file in one go, as the Write tool does.

```json
{
  "name": "test-fixer",
  "task": "Fix the failing tests in src/parser. You may edit only src/parser/ and tests/parser/. Run the tests to check, then summarise what you changed.",
  "folder": ".",
  "owns": ["src/parser", "tests/parser"],
  "readOnly": false,
  "model": "sonnet",
  "check": "npm test"
}
```

**2. Send it**, giving the draft's name without `.json`:

- PowerShell: `powershell -NoProfile -ExecutionPolicy RemoteSigned -File $env:AGENT_TERMINAL_SEND -Name test-fixer-1`
- Bash: `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$AGENT_TERMINAL_SEND" -Name test-fixer-1`

The script signs the draft with your key, puts the signed request in `.agent-terminal/requests/`, deletes
the draft, and prints where the outcome will appear. If it prints "Not sent", it says why. A draft
holding a `"key"` field is deleted without being sent.

| Field | What to put |
|---|---|
| `name` | A short label for the pane's title bar (1 to 40 characters, no control characters, no invisible characters). Each sub-agent's tab gets its own colour. |
| `task` | The sub-agent's whole prompt: it sees nothing else from you. Give it the context it needs, and say which paths it may edit, because it only knows what the task says. Up to 2000 characters. It can't start with `-` or contain control characters, except new lines and tabs. |
| `folder` | Where it works, relative to this project's top folder. It must be an existing folder inside this project. |
| `owns` | The paths it will edit, relative to the project's top folder (not to `folder`). They must not overlap the paths of any sub-agent that is queued, running or still open. Leave it empty (`[]`) when `readOnly` is true. |
| `readOnly` | `true` for research or review work. The sub-agent can then only read and search files inside its `folder` (Read, Glob and Grep): no editing, no shell commands, no MCP tools and no web. `false` if it will edit the paths in `owns`. |
| `model` | Optional. A model name for the sub-agent, such as `opus`, `sonnet` or `claude-sonnet-5-5`. Leave it out to use Claude Code's default. |
| `resume` | Optional. The name of an earlier request in this project (without `.json`), to reopen that sub-agent where it left off: its conversation continues, and `task` is its next message. Leave out `folder`, `owns`, `readOnly`, `model` and `check`: they come from the earlier one. Use it to finish work that was cut off, or to follow up, instead of starting over. |
| `check` | Optional. A command that proves the work is done, such as `npm test`. It runs after the sub-agent's Claude Code exits, from the project's top folder, in Command Prompt (cmd.exe), and must finish within 10 minutes. The sub-agent only **passes** if this command succeeds (exit code 0). One line, up to 500 characters. Not allowed with `readOnly`. Without a check, a sub-agent passes when Claude Code exits normally. |

There is no `key` field. A request or draft that has one is refused.

### Writing a task

Most of a sub-agent's time goes to finding things out and waiting on checks, not to reading your task.
These habits make it faster and cheaper without making the work worse:

- **Hand over what you found.** Name the files, functions and cause you already know, so it doesn't
  spend its first minutes finding them again.
- **Search first.** Tell it to find code with Grep and read only the part it needs. Whole big files fill
  its context, and a full context gets summarised, which loses detail.
- **Slow checks once.** Fast tests while it works; slow ones (a browser test, screenshots at many sizes)
  once at the end, or as its `check`. Screenshots: it looks only at the ones a report flags.
- **One piece each.** Two sub-agents changing the same running app at once break each other's tests:
  give each one an independent piece, or run them one after the other.
- **Standards, not titles.** "You are a senior engineer" adds little. The edge cases to test, the limits
  and what done looks like are what raise the quality.
- **Ask, don't do.** When matt asks for sub-agents, send requests instead of doing the work in your own
  pane. Work outside this project can't be requested: tell matt to open that folder in mtos.

### What the app checks

The app reads each request within about a second and deletes the file. Then it checks:

- it was signed with the Proctor's key, and hasn't been sent before (sub-agents and plain terminals can't make requests);
- `folder` and every `owns` path are inside this project (links are followed, and network paths are refused);
- no `owns` path overlaps a queued, running or still open sub-agent's, where a folder overlaps everything inside it;
- there is room for another pane (at most 6 small panes; a finished sub-agent's pane counts until matt closes it);
- `check`, if given, is one line of plain text, and the request isn't read-only;
- no field holds an invisible or direction-changing character, such as a zero-width space (U+200B), a
  right-to-left override (U+202E), a byte-order mark or a no-break space. matt must see exactly what
  the sub-agent gets, so write the task in plain visible text. Letters from any language are fine.

If any check fails, nothing opens. If they all pass, matt sees an approval window: where it works, what it
will edit and its check at the top, then your task exactly as the sub-agent gets it. When matt clicks
**Approve**, a new pane opens. At most **2** sub-agents run at once: a third one waits, queued, in its pane
and starts by itself when a running one ends. Just before it starts, the app checks once more that its
folder is still the same one. It runs Claude Code with your task as its prompt, in normal permission mode:
edits inside its `owns` go through without asking, and it asks matt before every command and any other edit. The pane is a PowerShell running `.agent-terminal/run-agent.ps1`,
which reads the task from its own file. The app asks it to end its last message with the line
`[mtos: done]` when its task is finished, and then runs the check while its Claude Code stays open for matt.
matt can stop any sub-agent at any time, and reopen an ended one from its pane.
In `.agent-terminal/`, only write new drafts: the send script writes the requests, and the app writes its
scripts, task files and results itself.

### Results

For each request the app writes `.agent-terminal/results/<the same file name>`, and updates it as things
happen:

| `status` | Meaning |
|---|---|
| `rejected` | A check failed. `reasons` lists every problem. Fix them and send a new request. A reason starting `not started:` means the folder changed after matt approved: tell matt, and don't just send it again. |
| `denied` | matt clicked Deny. Don't send the same request again without asking matt. |
| `approved` | matt approved it; its pane is opening. |
| `queued` | It waits for one of the 2 running sub-agents to end. |
| `running` | Its Claude Code is working (then its check runs). |
| `passed` | It said it is done, or Claude Code exited normally, and its check (if any) succeeded. |
| `failed` | It didn't pass: Claude Code failed or didn't start, or its check failed or took too long. |
| `stopped` | matt stopped it, closed its pane, or closed mtos. |

Once it has ended (`passed`, `failed` or `stopped`), the result file also has `exitCode` (Claude Code's),
`said` (its last message, if it said it was done: its claim, not proof),
`check` (the command, its result, its exit code and its last lines of output) and `changes` (the files that
differ from the last commit in its `owns` paths). A short summary of the same is written next to it:
`.agent-terminal/results/<name>.summary.md`. Read it before you tell matt the work is done, and look at
the changes yourself: a passing check only means the command succeeded.

After it says it is done, `"claudeOpen": true` means matt can still talk to it in its pane: it keeps its
`owns` paths until matt closes it, but frees its place, so a queued one starts. If it does more and says it
is done again, the result is rewritten.

matt has to click a button first, so a result can take a while. Check the file again before you assume anything.
<!-- mtos: Proctor rules end -->
