// preload.ts: the bridge between the window and the main process.
// It runs just before the page loads and hands the page four small sets of
// functions: window.shells for the panes, window.mtosMode for the Proctor /
// Terminal switch, and window.projects and window.github for the Projects
// page. Because contextIsolation is on, the page gets nothing else: no Node,
// no Electron, no file access.
// Every pane function takes the pane number, so one bridge serves every pane.

import { contextBridge, ipcRenderer } from 'electron';

interface ApprovedAgent {
  ticket: string;
  name: string;
  readOnly: boolean;
  model: string | null;
}

contextBridge.exposeInMainWorld('shells', {
  // Start a PowerShell for pane `id` at this grid size.
  start: (id: number, cols: number, rows: number) => ipcRenderer.send('shell:start', id, cols, rows),

  // Start the approved sub-agent with this ticket in pane `id`. The page
  // never sees the command; it only hands back the ticket it was given.
  startAgent: (id: number, ticket: string, cols: number, rows: number) =>
    ipcRenderer.send('shell:start-agent', id, ticket, cols, rows),

  // Send keystrokes (or pasted text) to pane `id`'s process.
  write: (id: number, data: string) => ipcRenderer.send('shell:input', id, data),

  // Tell pane `id`'s process its grid changed size.
  resize: (id: number, cols: number, rows: number) => ipcRenderer.send('shell:resize', id, cols, rows),

  // End pane `id`'s process (a sub-agent still at work is stopped).
  kill: (id: number) => ipcRenderer.send('shell:kill', id),

  // Stop the sub-agent in pane `id`, and everything it started.
  stop: (id: number) => ipcRenderer.send('agent:stop', id),

  // Reopen the ended sub-agent in pane `id`: its conversation continues.
  reopen: (id: number) => ipcRenderer.send('agent:reopen', id),

  // Stop every queued and running sub-agent.
  stopAll: () => ipcRenderer.send('agent:stop-all'),

  // Run `callback` with everything any process prints, and which pane it belongs to.
  onOutput: (callback: (id: number, data: string) => void) => {
    ipcRenderer.on('shell:output', (_event, id: number, data: string) => callback(id, data));
  },

  // Run `callback` when a pane's process has ended.
  onExit: (callback: (id: number) => void) => {
    ipcRenderer.on('shell:exit', (_event, id: number) => callback(id));
  },

  // Run `callback` when a pane's PowerShell is about to be restarted (the
  // first pane, when a project opens or the mode changes): clear its screen.
  onReset: (callback: (id: number) => void) => {
    ipcRenderer.on('shell:reset', (_event, id: number) => callback(id));
  },

  // Run `callback` when you have approved a sub-agent and it needs a pane.
  onAgentApproved: (callback: (agent: ApprovedAgent) => void) => {
    ipcRenderer.on('agent:open', (_event, agent: ApprovedAgent) => callback(agent));
  },

  // Run `callback` when a sub-agent's status changes: queued, running,
  // passed, failed or stopped; `open`: it said its task is done, and its
  // Claude Code is still open.
  onAgentStatus: (callback: (id: number, status: string, open: boolean) => void) => {
    ipcRenderer.on('agent:status', (_event, id: number, status: string, open?: unknown) => callback(id, status, open === true));
  },
});

contextBridge.exposeInMainWorld('mtosSettings', {
  // The pin and the approve keys, with whether Windows gave mtos the keys.
  get: () => ipcRenderer.invoke('settings:get'),
  // Change some of them; main.ts checks every value.
  set: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
  // The approve keys were pressed while another program was in front.
  onApproveKey: (callback: () => void) => {
    ipcRenderer.on('approve:key', () => callback());
  },
});

contextBridge.exposeInMainWorld('mtosMode', {
  // Switch to 'proctor' or 'terminal' mode. main.ts asks first if that would
  // end anything.
  set: (mode: string) => ipcRenderer.invoke('mode:set', mode),
});

contextBridge.exposeInMainWorld('projects', {
  // A project given when mtos started, the open one, the mode, and the recent projects.
  info: () => ipcRenderer.invoke('project:info'),
  // Windows' folder picker. The chosen folder, or null.
  choose: () => ipcRenderer.invoke('project:choose'),
  // Check a folder, changing nothing.
  check: (folder: string) => ipcRenderer.invoke('project:check', folder),
  // Run `git init` in a folder that isn't a git repository.
  gitInit: (folder: string) => ipcRenderer.invoke('project:git-init', folder),
  // Open the project. addRules: add the Proctor's rules to its own CLAUDE.md.
  open: (folder: string, addRules: boolean) => ipcRenderer.invoke('project:open', folder, addRules),
});

contextBridge.exposeInMainWorld('github', {
  // Your GitHub repos, through the GitHub CLI (or why they can't be listed).
  repos: () => ipcRenderer.invoke('github:repos'),
  // Clone one of them: main.ts asks where to put it. Returns the new folder.
  clone: (fullName: string) => ipcRenderer.invoke('github:clone', fullName),
  // The open project's remotes, branch, and commits that aren't pushed.
  status: () => ipcRenderer.invoke('github:status'),
  // Push the branch (main.ts asks you to confirm first).
  push: (remote: string | null) => ipcRenderer.invoke('github:push', remote),
  // Create a GitHub repository and push to it (main.ts asks you to confirm first).
  create: (name: string, visibility: string) => ipcRenderer.invoke('github:create', name, visibility),
});
