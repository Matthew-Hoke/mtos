// main.ts: the main process. It owns the window and every pane's process:
// PowerShell for the Proctor and terminals, and for sub-agents a PowerShell
// that runs claude through .agent-terminal\run-agent.ps1. The page never touches them itself; it only sends and receives
// messages through the bridge in preload.ts. Every message carries the
// number of the pane it belongs to.

import { app, BrowserWindow, ipcMain, Menu, shell, type IpcMainEvent } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as pty from '@lydell/node-pty';
import { toWindowsCommandLine } from './commandline';
import { tellNotStarted } from './approval';
import { folderStillTheSame, startGatekeeper, writeResult, type AgentRequest } from './requests';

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

// The launcher script for sub-agents. The app keeps its own copy and writes it
// into the project before every launch, so an edited copy never runs.
const runAgentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'run-agent.ps1'));
const appFolder = path.join(projectRoot, '.agent-terminal');

// The script the Proctor runs to send a request (it signs it with the
// Proctor's key). It stays in the app's own folder, outside the project, so
// no sub-agent working in the project can quietly change it.
const sendRequestScript = path.join(__dirname, '..', 'src', 'send-request.ps1');

// Links from terminal output open in your own browser, and only web links.
function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// What run-agent.ps1 prints (as an invisible escape sequence) when claude has
// exited: the pane's secret end-nonce and claude's exit code.
const AGENT_ENDED = /\x1b\]7717;agent-ended;([0-9a-f]{32});(-?\d+|none|folder-changed)\x07/;

type Role = 'proctor' | 'terminal' | 'subagent';

interface Shell {
  proc: pty.IPty;
  exited: Promise<void>; // settles once this process has really ended
  killed: boolean;
  role: Role;
  key: string; // this pane's secret, given to its process as AGENT_TERMINAL_KEY
  agent?: AgentRequest; // set for sub-agent panes
  agentRunning: boolean; // true until claude in this pane has exited
  endNonce?: string; // proves an "agent ended" signal came from run-agent.ps1
  tail: string; // the end of recent output, to catch a signal split across chunks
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
    title: 'mtos',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'), // every size, so the title bar's 16 px one is sharp
    backgroundColor: '#0a0a0a',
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

// The window only ever shows mtos's own page. Every web page Electron makes
// (the window, and anything that tries to open another) gets three rules:
//  - it may not navigate anywhere: not by a link, not by a script, and not
//    by a file or link dropped on it (which a browser would open);
//  - it may not open new windows: a web link goes to your default browser
//    instead, and anything else (files, scripts) is simply refused;
//  - it may not embed other pages (<webview>).
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

function sendToPage(channel: string, ...args: unknown[]): void {
  if (win && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
}

// Starts one PowerShell inside a pseudo-terminal sized to its pane's grid.
// Each gets its own secret key, and is told its role.
function startProcess(
  id: number, cols: number, rows: number, role: Role, file: string, args: string[] | string, cwd: string,
  agent?: { request: AgentRequest; env: Record<string, string>; endNonce: string },
): void {
  const key = randomBytes(16).toString('hex');
  let proc: pty.IPty;
  try {
    proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: {
        ...(process.env as Record<string, string>),
        AGENT_TERMINAL_ROLE: role,
        AGENT_TERMINAL_KEY: key,
        AGENT_TERMINAL_PROJECT: projectRoot,
        ...(role === 'proctor' ? { AGENT_TERMINAL_SEND: sendRequestScript } : {}),
        ...agent?.env,
      },
    });
  } catch (err) {
    sendToPage('shell:output', id, `\r\nCould not start ${path.basename(file)}: ${(err as Error).message}\r\n`);
    if (agent) agentEnded(id, agent.request, null, (err as Error).message);
    return; // the pane stays, showing the error, until you close it
  }
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const shell: Shell = { proc, exited, killed: false, role, key, agent: agent?.request, agentRunning: !!agent, endNonce: agent?.endNonce, tail: '' };
  shells.set(id, shell);

  // Everything this process prints goes to its pane. In a sub-agent's pane,
  // also watch for run-agent.ps1's signal that claude has exited.
  proc.onData((data) => {
    sendToPage('shell:output', id, data);
    if (!shell.agentRunning || !shell.agent) return;
    shell.tail = (shell.tail + data).slice(-512);
    const signal = AGENT_ENDED.exec(shell.tail);
    if (signal && signal[1] === shell.endNonce) {
      shell.agentRunning = false;
      shell.tail = '';
      if (signal[2] === 'folder-changed') notStartedAtLastLook(id, shell.agent);
      else agentEnded(id, shell.agent, signal[2] === 'none' ? null : Number(signal[2]));
    }
  });

  proc.onExit(({ exitCode }) => {
    shells.delete(id);
    markExited();
    sendToPage('shell:exit', id, exitCode); // the page removes the pane
    // A sub-agent's pane closed while claude was still running.
    if (shell.agent && shell.agentRunning) agentEnded(id, shell.agent, null, 'its pane was closed while it was running');
    if (id === PROCTOR_ID) win?.close(); // the Proctor ending closes the window, as in step 1
  });
}

// A sub-agent's claude has exited: its paths are free again. Its pane stays
// open as a normal PowerShell until you close it.
function agentEnded(id: number, request: AgentRequest, exitCode: number | null, reason?: string): void {
  writeResult(projectRoot, request.file, { status: 'ended', name: request.name, exitCode, ...(reason ? { reasons: [reason] } : {}) });
  sendToPage('agent:ended', id, exitCode);
}

// run-agent.ps1's own last look found the folder changed in the moment between
// the app's check and its PowerShell starting, so claude never ran. The pane
// stays, showing what changed.
function notStartedAtLastLook(id: number, request: AgentRequest): void {
  const reason = 'its folder changed in the moment before claude started (its pane says how)';
  writeResult(projectRoot, request.file, { status: 'rejected', name: request.name, reasons: [`not started: ${reason}`] });
  sendToPage('agent:ended', id, null);
  tellNotStarted(win, request.name, reason);
}

// Gets an approved sub-agent ready to start: writes the launcher script and
// the task file, and returns the PowerShell command and the pane's extras.
// The task travels only inside the task file, never on a command line here.
function prepareAgent(request: AgentRequest, claude: string) {
  const tasksFolder = path.join(appFolder, 'tasks');
  fs.mkdirSync(tasksFolder, { recursive: true });
  const script = path.join(appFolder, 'run-agent.ps1');
  fs.writeFileSync(script, runAgentSource);

  const base = path.basename(request.file, '.json').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
  const taskFile = path.join(tasksFolder, `${base}-${randomBytes(4).toString('hex')}.json`);
  const body = Buffer.from(
    JSON.stringify({ name: request.name, task: request.task, readOnly: request.readOnly, model: request.model, folder: request.folder }, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(taskFile, body);

  const endNonce = randomBytes(16).toString('hex');
  return {
    // -ExecutionPolicy RemoteSigned applies to this one PowerShell only: Windows'
    // default (Restricted) refuses to run any script file.
    args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'RemoteSigned', '-File', script, '-TaskFile', taskFile],
    env: {
      AGENT_TERMINAL_CLAUDE: claude,
      AGENT_TERMINAL_TASK_SHA256: createHash('sha256').update(body).digest('hex'),
      AGENT_TERMINAL_END_NONCE: endNonce,
    },
    endNonce,
  };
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
  // The last look at its folder, right before it starts: it must still be the
  // same real folder, inside the project (see folderStillTheSame). If not,
  // nothing runs, and the pane the page made for it goes away.
  const changed = folderStillTheSame(projectRoot, request);
  if (changed) {
    writeResult(projectRoot, request.file, { status: 'rejected', name: request.name, reasons: [`not started: ${changed}`] });
    sendToPage('shell:exit', id, null);
    tellNotStarted(win, request.name, changed);
    return;
  }
  let launch: ReturnType<typeof prepareAgent>;
  try {
    launch = prepareAgent(request, claudePath);
  } catch (err) {
    sendToPage('shell:output', id, `\r\nCould not prepare the sub-agent: ${(err as Error).message}\r\n`);
    agentEnded(id, request, null, (err as Error).message);
    return;
  }
  // The arguments are the app's own paths; run-agent.ps1 reads the task itself.
  // It starts in the folder's real path, just checked.
  startProcess(id, cols as number, rows as number, 'subagent', 'powershell.exe', toWindowsCommandLine(launch.args), request.folder, {
    request,
    env: launch.env,
    endNonce: launch.endNonce,
  });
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

// The page sends this when a pane's close button is clicked.
ipcMain.on('shell:kill', (event, id: unknown) => {
  if (fromOurWindow(event) && isPaneId(id)) killShell(id);
});

// Windows groups the app's window under this ID, the same one the mtos
// shortcut carries (scripts/make-shortcut.cjs), so the taskbar shows the mtos
// icon and name, and a pinned shortcut reopens the app.
app.setAppUserModelId('mtos.agent-terminal');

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
    paneKeys: () => [...shells.values()].map((shell) => ({ key: shell.key, role: shell.role })),
    runningAgents: () => [
      ...[...shells.values()].flatMap((shell) => (shell.agent && shell.agentRunning ? [shell.agent] : [])),
      ...approved.values(),
    ],
    hasRoomForPane: () => shells.size - (shells.has(PROCTOR_ID) ? 1 : 0) + approved.size < MAX_SIDE_PANES,
    openAgent: (request) => {
      const ticket = randomBytes(16).toString('hex');
      approved.set(ticket, request);
      sendToPage('agent:open', { ticket, name: request.name, readOnly: request.readOnly, model: request.model });
    },
  });
});

// Closing the window quits the app...
app.on('window-all-closed', () => {
  app.quit();
});

// ...but the app holds the door until every process is gone, so no
// powershell.exe or claude.exe is left behind in Task Manager. (Ending a
// pane's pseudo-terminal also ends everything running in it, such as claude.)
app.on('will-quit', (event) => {
  if (quitting || shells.size === 0) return;
  quitting = true;
  event.preventDefault();
  Promise.all([...shells.keys()].map(killShell)).then(() => app.quit());
});
