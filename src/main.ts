// main.ts: the main process. It owns the window, every PowerShell and every
// sub-agent. The page never touches them itself; it only sends and receives
// messages through the bridge in preload.ts. Every message carries the
// number of the pane it belongs to.

import { app, BrowserWindow, ipcMain, Menu, type IpcMainEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as pty from '@lydell/node-pty';
import { toWindowsCommandLine } from './commandline';
import { startGatekeeper, writeResult, type AgentRequest } from './requests';

// Pane 1 is the Proctor. When its PowerShell ends, the window closes.
const PROCTOR_ID = 1;
const MAX_SIDE_PANES = 6; // the same limit as in renderer.ts

// The project: the folder the Proctor and its sub-agents work in.
const projectRoot = (() => {
  const dir = path.join(__dirname, '..', 'playground');
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync.native(dir);
})();

// claude.exe on PATH. Only a real .exe counts: a claude.cmd would be run
// through cmd.exe, which treats characters like & and | as commands.
const claudePath = (() => {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = dir && path.join(dir, 'claude.exe');
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
})();

type Role = 'proctor' | 'terminal' | 'subagent';

interface Shell {
  proc: pty.IPty;
  exited: Promise<void>; // settles once this process has really ended
  killed: boolean;
  role: Role;
  key: string; // this pane's secret, given to its process as AGENT_TERMINAL_KEY
  agent?: AgentRequest; // set for sub-agent panes
}

let win: BrowserWindow | null = null;
const shells = new Map<number, Shell>(); // pane number -> its process
const approved = new Map<string, AgentRequest>(); // ticket -> approved sub-agent whose pane is opening
let quitting = false;

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 460,
    title: 'Agent Terminal',
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // the page and the bridge live in separate worlds
      nodeIntegration: false, // the page cannot use Node
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  win.on('closed', () => {
    win = null;
  });
}

function sendToPage(channel: string, ...args: unknown[]): void {
  if (win && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
}

// Starts one process (PowerShell or claude) inside a pseudo-terminal sized to
// its pane's grid. Each gets its own secret key, and is told its role.
function startProcess(id: number, cols: number, rows: number, role: Role, file: string, args: string[] | string, cwd: string, agent?: AgentRequest): void {
  const key = randomBytes(16).toString('hex');
  let proc: pty.IPty;
  try {
    proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: { ...(process.env as Record<string, string>), AGENT_TERMINAL_ROLE: role, AGENT_TERMINAL_KEY: key, AGENT_TERMINAL_PROJECT: projectRoot },
    });
  } catch (err) {
    sendToPage('shell:output', id, `\r\nCould not start ${path.basename(file)}: ${(err as Error).message}\r\n`);
    if (agent) writeResult(projectRoot, agent.file, { status: 'ended', name: agent.name, reasons: [(err as Error).message] });
    return;
  }
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  shells.set(id, { proc, exited, killed: false, role, key, agent });

  // Everything this process prints goes to its pane.
  proc.onData((data) => sendToPage('shell:output', id, data));

  proc.onExit(() => {
    shells.delete(id);
    markExited();
    sendToPage('shell:exit', id); // the page removes the pane
    if (agent) writeResult(projectRoot, agent.file, { status: 'ended', name: agent.name }); // its paths are free again
    if (id === PROCTOR_ID) win?.close(); // the Proctor ending closes the window, as in step 1
  });
}

// Ends one process and waits until it is really gone. Gives up waiting
// after 3 seconds so the app can never hang on the way out.
function killShell(id: number): Promise<void> {
  const shell = shells.get(id);
  if (!shell) return Promise.resolve();
  if (!shell.killed) {
    shell.killed = true;
    shell.proc.kill();
  }
  return Promise.race([shell.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
}

// Only trust messages that come from our own window.
function fromOurWindow(event: IpcMainEvent): boolean {
  return win !== null && event.sender === win.webContents;
}

function isPaneId(id: unknown): id is number {
  return Number.isInteger(id) && (id as number) > 0;
}

function isGridSize(cols: unknown, rows: unknown): boolean {
  return Number.isInteger(cols) && Number.isInteger(rows) && (cols as number) > 0 && (rows as number) > 0;
}

// Finds the running process a message is about, if the message is valid.
function shellFor(event: IpcMainEvent, id: unknown): Shell | undefined {
  if (!fromOurWindow(event) || !isPaneId(id)) return undefined;
  const shell = shells.get(id);
  return shell && !shell.killed ? shell : undefined;
}

// The five messages the page can send (see preload.ts).
ipcMain.on('shell:start', (event, id: unknown, cols: unknown, rows: unknown) => {
  if (fromOurWindow(event) && isPaneId(id) && !shells.has(id) && isGridSize(cols, rows)) {
    const role = id === PROCTOR_ID ? 'proctor' : 'terminal';
    startProcess(id, cols as number, rows as number, role, 'powershell.exe', ['-NoLogo'], projectRoot);
  }
});

// Opens an approved sub-agent. The page only passes on the ticket it was
// given; the command itself never leaves this process.
ipcMain.on('shell:start-agent', (event, id: unknown, ticket: unknown, cols: unknown, rows: unknown) => {
  if (!fromOurWindow(event) || !isPaneId(id) || shells.has(id) || !isGridSize(cols, rows)) return;
  const request = typeof ticket === 'string' ? approved.get(ticket) : undefined;
  if (!request || !claudePath) return;
  approved.delete(ticket as string);
  // claude gets its task as one argument, in normal ("manual") permission
  // mode, which asks you before each edit or command. Read-only sub-agents
  // also lose Claude Code's file-editing tools.
  const args = [request.task, '--permission-mode', 'manual'];
  if (request.readOnly) args.push('--disallowedTools', 'Edit,Write,NotebookEdit');
  startProcess(id, cols as number, rows as number, 'subagent', claudePath, toWindowsCommandLine(args), request.folder, request);
});

ipcMain.on('shell:input', (event, id: unknown, data: unknown) => {
  const shell = shellFor(event, id);
  if (shell && typeof data === 'string') shell.proc.write(data);
});

ipcMain.on('shell:resize', (event, id: unknown, cols: unknown, rows: unknown) => {
  const shell = shellFor(event, id);
  if (!shell || !isGridSize(cols, rows)) return;
  try {
    shell.proc.resize(cols as number, rows as number);
  } catch {
    // It ended a moment ago; its exit message is on the way.
  }
});

ipcMain.on('shell:kill', (event, id: unknown) => {
  if (fromOurWindow(event) && isPaneId(id)) killShell(id);
});

app.whenReady().then(() => {
  // No menu bar. Its shortcuts (Ctrl+C, Ctrl+V, Ctrl+A, Ctrl+R, Ctrl+W...)
  // would steal keys that belong to PowerShell.
  Menu.setApplicationMenu(null);
  createWindow();

  // Watch <project>/.agent-terminal/requests/ for the Proctor's requests.
  startGatekeeper({
    projectRoot,
    claudePath,
    getWindow: () => win,
    keyOwner: (key) => [...shells.values()].find((shell) => shell.key === key)?.role,
    runningAgents: () => [...[...shells.values()].flatMap((shell) => (shell.agent ? [shell.agent] : [])), ...approved.values()],
    hasRoomForPane: () => shells.size - (shells.has(PROCTOR_ID) ? 1 : 0) + approved.size < MAX_SIDE_PANES,
    openAgent: (request) => {
      const ticket = randomBytes(16).toString('hex');
      approved.set(ticket, request);
      sendToPage('agent:open', { ticket, name: request.name, readOnly: request.readOnly });
    },
  });
});

// Closing the window quits the app...
app.on('window-all-closed', () => {
  app.quit();
});

// ...but the app holds the door until every process is gone, so no
// powershell.exe or claude.exe is left behind in Task Manager.
app.on('will-quit', (event) => {
  if (quitting || shells.size === 0) return;
  quitting = true;
  event.preventDefault();
  Promise.all([...shells.keys()].map(killShell)).then(() => app.quit());
});
