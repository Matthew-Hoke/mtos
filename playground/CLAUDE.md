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
| `subagent` | You are a sub-agent. Do only the task you were given. Never write request files. The app rejects them anyway. |
| `terminal` or empty | You are not the Proctor. Don't make requests. |

## Requesting a sub-agent

A sub-agent is a separate Claude Code session in its own pane, working on one task you hand it. To ask
for one, write a JSON file into `.agent-terminal/requests/` at the root of this folder, for example
`.agent-terminal/requests/test-fixer-1.json`. Use a new file name for each request. Write the whole
file in one go, as the Write tool does.

```json
{
  "name": "test-fixer",
  "task": "Fix the failing tests in src/parser. You may edit only src/parser/ and tests/parser/. Run the tests to check, then summarise what you changed.",
  "folder": ".",
  "owns": ["src/parser", "tests/parser"],
  "readOnly": false,
  "model": "sonnet",
  "key": "<your AGENT_TERMINAL_KEY>"
}
```

| Field | What to put |
|---|---|
| `name` | A short label for the pane's title bar (1 to 40 characters, no control characters). Each sub-agent's tab gets its own colour. |
| `task` | The sub-agent's whole prompt: it sees nothing else from you. Give it the context it needs, and say which paths it may edit, because it only knows what the task says. Up to 2000 characters. It can't start with `-` or contain control characters, except new lines and tabs. |
| `folder` | Where it works, relative to this folder. It must be an existing folder inside this project. |
| `owns` | The paths it will edit, relative to this folder (not to `folder`). They must not overlap any running sub-agent's paths. Leave it empty (`[]`) when `readOnly` is true. |
| `readOnly` | `true` for research or review work. The app then turns off Claude Code's file-editing tools for it. `false` if it will edit the paths in `owns`. |
| `model` | Optional. A model name for the sub-agent, such as `opus`, `sonnet` or `claude-sonnet-5-5`. Leave it out to use Claude Code's default. |
| `key` | Your key. Read it with `echo "$AGENT_TERMINAL_KEY"` (Bash) or `$env:AGENT_TERMINAL_KEY` (PowerShell). It proves the request comes from the Proctor. Don't copy it anywhere else: not into a task, notes or other files. |

### What the app checks

The app reads each request within about a second and deletes the file. Then it checks:

- the key is the Proctor's (sub-agents and plain terminals can't make requests);
- `folder` and every `owns` path are inside this project (links are followed, and network paths are refused);
- no `owns` path overlaps a running sub-agent's, where a folder overlaps everything inside it;
- at most **2** sub-agents are running;
- there is room for another pane (at most 6 small panes; a finished sub-agent's pane counts until matt closes it).

If any check fails, nothing opens. If they all pass, matt sees a dialog with the task and the paths. Only
when matt clicks **Approve** does a new pane open, running Claude Code with your task as its prompt, in
normal permission mode. That means it asks matt before each edit or command. The pane is a PowerShell running
`.agent-terminal/run-agent.ps1`, which reads the task from its own file. When Claude Code exits, the pane
stays open as a normal PowerShell, with an "agent ended" line. Don't edit anything in `.agent-terminal/`
except new request files: the app rewrites its scripts and task files itself.

### Results

For each request the app writes `.agent-terminal/results/<the same file name>`:

| `status` | Meaning |
|---|---|
| `rejected` | A check failed. `reasons` lists every problem. Fix them and send a new request. |
| `denied` | matt clicked Deny. Don't send the same request again without asking matt. |
| `approved` | The sub-agent's pane is opening. |
| `ended` | The sub-agent's Claude Code has exited (or its pane was closed), so its `owns` paths are free again. `exitCode` says how it ended; anything but 0 (or `null`) means it failed, and its pane still shows why. |

A sub-agent doesn't end when its task is done: Claude Code waits for more input until matt types `/exit` or
closes the pane. So `ended` can come long after the work is finished.

matt has to click a button first, so a result can take a while. Check the file again before you assume anything.
