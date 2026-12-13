# agent-terminal: instructions for the Proctor

This folder is the project that agent-terminal's panes work in. The **Proctor** is the Claude Code
session that matt starts in the big left pane. Only the Proctor may request sub-agents.

## First: are you the Proctor?

Check your role before anything else in this file:

- Bash: `echo "$AGENT_TERMINAL_ROLE"`
- PowerShell: `$env:AGENT_TERMINAL_ROLE`

| Role | What it means |
|---|---|
| `proctor` | You are the Proctor. The rest of this file is for you. |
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

**1. Write the request as a draft** in `.agent-terminal/drafts/` at the root of this folder, for example
`.agent-terminal/drafts/test-fixer-1.json`. Use a new name for each request (letters, digits, `.`, `-`
and `_` only). Write the whole file in one go, as the Write tool does.

```json
{
  "name": "test-fixer",
  "task": "Fix the failing tests in src/parser. You may edit only src/parser/ and tests/parser/. Run the tests to check, then summarise what you changed.",
  "folder": ".",
  "owns": ["src/parser", "tests/parser"],
  "readOnly": false,
  "model": "sonnet"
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
| `folder` | Where it works, relative to this folder. It must be an existing folder inside this project. |
| `owns` | The paths it will edit, relative to this folder (not to `folder`). They must not overlap any running sub-agent's paths. Leave it empty (`[]`) when `readOnly` is true. |
| `readOnly` | `true` for research or review work. The sub-agent can then only read and search files inside its `folder` (Read, Glob and Grep): no editing, no shell commands, no MCP tools and no web. `false` if it will edit the paths in `owns`. |
| `model` | Optional. A model name for the sub-agent, such as `opus`, `sonnet` or `claude-sonnet-5-5`. Leave it out to use Claude Code's default. |

There is no `key` field. A request or draft that has one is refused.

### What the app checks

The app reads each request within about a second and deletes the file. Then it checks:

- it was signed with the Proctor's key, and hasn't been sent before (sub-agents and plain terminals can't make requests);
- `folder` and every `owns` path are inside this project (links are followed, and network paths are refused);
- no `owns` path overlaps a running sub-agent's, where a folder overlaps everything inside it;
- at most **2** sub-agents are running;
- there is room for another pane (at most 6 small panes; a finished sub-agent's pane counts until matt closes it);
- no field holds an invisible or direction-changing character, such as a zero-width space (U+200B), a
  right-to-left override (U+202E), a byte-order mark or a no-break space. matt must see exactly what
  the sub-agent gets, so write the task in plain visible text. Letters from any language are fine.

If any check fails, nothing opens. If they all pass, matt sees an approval window: where it works and what it
will edit at the top, then your task exactly as the sub-agent gets it. Only when matt clicks **Approve**, and
the app has checked once more that the folder is still the same one, does a new pane open, running Claude Code with your task as its prompt, in
normal permission mode. That means it asks matt before each edit or command. The pane is a PowerShell running
`.agent-terminal/run-agent.ps1`, which reads the task from its own file. When Claude Code exits, the pane
stays open as a normal PowerShell, with an "agent ended" line. In `.agent-terminal/`, only write new drafts:
the send script writes the requests, and the app writes its scripts, task files and results itself.

### Results

For each request the app writes `.agent-terminal/results/<the same file name>`:

| `status` | Meaning |
|---|---|
| `rejected` | A check failed. `reasons` lists every problem. Fix them and send a new request. A reason starting `not started:` means the folder changed after matt approved: tell matt, and don't just send it again. |
| `denied` | matt clicked Deny. Don't send the same request again without asking matt. |
| `approved` | The sub-agent's pane is opening. It can still turn into `rejected` if the folder changed before the sub-agent started. |
| `ended` | The sub-agent's Claude Code has exited (or its pane was closed), so its `owns` paths are free again. `exitCode` says how it ended; anything but 0 (or `null`) means it failed, and its pane still shows why. |

A sub-agent doesn't end when its task is done: Claude Code waits for more input until matt types `/exit` or
closes the pane. So `ended` can come long after the work is finished.

matt has to click a button first, so a result can take a while. Check the file again before you assume anything.
