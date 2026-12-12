// preload.ts: the bridge between the window and the main process.
// It runs just before the page loads and hands the page exactly nine
// functions, as window.shells. Because contextIsolation is on, the page gets
// nothing else: no Node, no Electron, no file access.
// Every function takes the pane number, so one bridge serves every pane.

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

  // End pane `id`'s process.
  kill: (id: number) => ipcRenderer.send('shell:kill', id),

  // Run `callback` with everything any process prints, and which pane it belongs to.
  onOutput: (callback: (id: number, data: string) => void) => {
    ipcRenderer.on('shell:output', (_event, id: number, data: string) => callback(id, data));
  },

  // Run `callback` when a pane's process has ended.
  onExit: (callback: (id: number) => void) => {
    ipcRenderer.on('shell:exit', (_event, id: number) => callback(id));
  },

  // Run `callback` when you have approved a sub-agent and it needs a pane.
  onAgentApproved: (callback: (agent: ApprovedAgent) => void) => {
    ipcRenderer.on('agent:open', (_event, agent: ApprovedAgent) => callback(agent));
  },

  // Run `callback` when a sub-agent's claude has exited (its pane carries on
  // as a normal PowerShell). exitCode is null if claude never started.
  onAgentEnded: (callback: (id: number, exitCode: number | null) => void) => {
    ipcRenderer.on('agent:ended', (_event, id: number, exitCode: number | null) => callback(id, exitCode));
  },
});
