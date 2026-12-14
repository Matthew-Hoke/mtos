// main.ts: the main process. It owns the window and every pane's process:
// PowerShell for the Proctor and terminals, and for sub-agents a PowerShell
// that runs claude through .agent-terminal\run-agent.ps1. The page never
// touches them itself; it only sends and receives messages through the bridge
// in preload.ts. Every message carries the number of the pane it belongs to.
//
// mtos starts in your home folder, with sub-agents off. The Projects page (the
// house in the toolbar) opens a project (projects.ts): from then on the
// Proctor and new panes work in it, and the Proctor may ask for sub-agents.
// main.ts follows each sub-agent from approval to the end: queued, running,
// then passed, failed or stopped, with a summary for the Proctor (summary.ts).
// The same page lists your GitHub repos and uploads the open project
// (github.ts); every push or new repository is confirmed here first.

import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as pty from '@lydell/node-pty';
import { toWindowsCommandLine } from './commandline';
import { tellNotStarted } from './approval';
import { findOnPath } from './git';
import {
  cloneFolderName, cloneRepo, createRepo, findGh, ghLogin, isFullName, lastLines, listRepos, pushBranch, pushTarget, redactUrl,
  repoNameProblem, repoState, repoVisibility, suggestRepoName, visibilityLabel, INSTALL_GH, SIGN_IN_GH,
} from './github';
import { editRules, protectRules } from './permissions';
import { applyRules, excludeAppFolder, initRepo, inspectProject, loadRecents, rememberProject } from './projects';
import { folderStillTheSame, ownsOverlap, startGatekeeper, writeResult, type AgentRequest } from './requests';
import { findSession, rememberSession } from './sessions';
import { changesIn, plainTail, writeSummary, type Changes } from './summary';
import { DONE_PROMPT, projectsFolder, watchTranscript, type DoneTurn } from './transcript';
import { DEFAULT_APPROVE_KEY, DEFAULTS, keyComboProblem, loadSettings, saveSettings, type Settings } from './settings';

// Pane 1 is the Proctor. When its PowerShell ends, the window closes.
const PROCTOR_ID = 1;
const MAX_SIDE_PANES = 6; // the same limit as in renderer.ts
const MAX_RUNNING = 2; // sub-agents running at once; more wait in a queue
const APP_DIR = path.join(__dirname, '..');
const ICON = path.join(APP_DIR, 'assets', 'icon.ico');
const APP_ID = 'mtos.agent-terminal'; // the same ID the desktop shortcut carries (scripts/make-shortcut.cjs)
// How long a sub-agent's check may run. (MTOS_CHECK_TIMEOUT_SECONDS shortens it, for the tests.)
const CHECK_TIMEOUT_SECONDS = Number(process.env.MTOS_CHECK_TIMEOUT_SECONDS) > 0 ? Number(process.env.MTOS_CHECK_TIMEOUT_SECONDS) : 600;

// The project: the folder the Proctor and its sub-agents work in. It is null
// until you open one on the Projects page; until then every pane starts in
// your home folder and sub-agents are off. A project can also be given when
// mtos starts, with --project=<folder> or MTOS_PROJECT.
let projectRoot: string | null = null;
let stopWatching: (() => void) | null = null; // stops the current project's gatekeeper
const homeFolder = () => os.homedir();
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
// How long a command question must have been on screen before the approve
// keys answer it (tests may change it; never under 200 ms).
const APPROVE_SETTLE_MS = Math.min(Math.max(Number(process.env.MTOS_APPROVE_SETTLE_MS) || 600, 200), 10000);
const presetProject = process.env.MTOS_PROJECT || process.argv.find((a) => a.startsWith('--project='))?.slice('--project='.length) || null;
const recentFile = () => path.join(app.getPath('userData'), 'recent-projects.json');
// mtos's own record of each sub-agent's Claude Code session, for reopening (sessions.ts).
const sessionsFile = () => path.join(app.getPath('userData'), 'agent-sessions.json');
const rulesText = () => fs.readFileSync(path.join(APP_DIR, 'src', 'proctor-rules.md'), 'utf8');

// claude.exe and git.exe on PATH. Only a real .exe counts: a claude.cmd
// would be run through cmd.exe, which treats characters like & and | as commands.
const claudePath = findOnPath('claude.exe');
const gitPath = findOnPath('git.exe');

// The launcher script for sub-agents. The app keeps its own copy and writes it
// into the project before every launch, so an edited copy never runs.
const runAgentSource = fs.readFileSync(path.join(APP_DIR, 'src', 'run-agent.ps1'));

// The script the Proctor runs to send a request (it signs it with the
// Proctor's key). It stays in the app's own folder, outside the project, so
// no sub-agent working in the project can quietly change it.
const sendRequestScript = path.join(APP_DIR, 'src', 'send-request.ps1');

// Links from terminal output open in your own browser, and only web links.
function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// What run-agent.ps1 prints (as invisible escape sequences), each carrying the
// pane's secret end-nonce, so nothing else can fake them:
//  - check-start: the check begins (its output is kept for the summary);
//  - agent-ended: claude's exit code (or none / folder-changed) and the check's
//    result: none, skipped, passed, failed:<code>, timeout or error.
const CHECK_START = /\x1b\]7717;check-start;([0-9a-f]{32})\x07/g;
const AGENT_ENDED = /\x1b\]7717;agent-ended;([0-9a-f]{32});(-?\d+|none|folder-changed)(?:;(none|skipped|passed|failed:-?\d+|timeout|error))?\x07/g;

type Role = 'proctor' | 'terminal' | 'subagent';

interface Shell {
  proc: pty.IPty;
  exited: Promise<void>; // settles once this process has really ended
  killed: boolean;
  role: Role;
  key: string; // this pane's secret, given to its process as AGENT_TERMINAL_KEY
  agentRunning: boolean; // a sub-agent pane: true until run-agent.ps1 says it ended
  endNonce?: string; // proves a signal came from run-agent.ps1
  tail: string; // the end of recent output, to catch a signal split across chunks
  checking: boolean; // its check is running
  checkOutput: string; // what the check printed (the last 64 KB)
  replaced?: boolean; // the Proctor's old PowerShell, ended to restart it in a new project
}

// A sub-agent's pane, from approval until you close it. Its status:
//   queued    waiting for one of the running sub-agents to end
//   starting  being started (a moment)
//   running   claude, then its check, are running
//   passed / failed / stopped   it has ended (or it said its task is done,
//             and its check ran: then its Claude Code may still be open)
type AgentStatus = 'queued' | 'starting' | 'running' | 'passed' | 'failed' | 'stopped';
type StopReason = 'stop' | 'closed' | 'quit' | 'switch' | 'mode';

interface AgentPane {
  request: AgentRequest;
  root: string; // its project (another may be opened while it runs; it is stopped first)
  status: AgentStatus;
  cols: number;
  rows: number;
  before: Changes | null; // its paths when it started
  started: string | null;
  stopping: StopReason | null;
  sessionId: string | null; // its Claude Code session, chosen when it first starts
  resume: boolean; // its next start continues that session (after Reopen, or a "resume" request)
  message: string; // what it gets as its next message: the task, or nothing when you reopen it
  reopening: boolean;
  claudeOpen: boolean; // it said its task is done, and its Claude Code is still open for matt
  said: string | null; // its last message when it said so: its own summary
  unwatch: (() => void) | null; // stops watching its transcript for the done line
  doneBusy: boolean; // its check is running after it said done
  doneAgain: DoneTurn | null; // it said done again meanwhile: run the check once more
  checkChild: ChildProcess | null; // that check
  keep: boolean; // you clicked Stop on it while its Claude Code was open: the pane stays
  lastResult: Record<string, unknown> | null; // what its result file says now
  finishes: number; // finishAgent calls so far: only the latest one writes its result
}

const isActive = (a: AgentPane) => a.status === 'queued' || a.status === 'starting' || a.status === 'running';
// It holds its paths: queued or running, or done with its Claude Code still open.
const holdsPaths = (a: AgentPane) => isActive(a) || a.claudeOpen;

let win: BrowserWindow | null = null;
const shells = new Map<number, Shell>(); // pane number -> its process
const approved = new Map<string, { request: AgentRequest; root: string }>(); // ticket -> approved sub-agent whose pane is opening
const agentPanes = new Map<number, AgentPane>(); // pane number -> its sub-agent
const queue: number[] = []; // queued sub-agents' panes, first come first started
let quitting = false;
let opening = false;
let githubBusy = false; // one clone, push or new repository at a time

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 460,
    title: 'mtos',
    icon: ICON, // every size, so the title bar's 16 px one is sharp
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // the page and the bridge live in separate worlds
      nodeIntegration: false, // the page cannot use Node
      sandbox: true,
    },
  });
  // The taskbar button: the mtos icon and name, however mtos was started, and
  // pinning it to the taskbar pins mtos (not Electron).
  win.setAppDetails({
    appId: APP_ID,
    appIconPath: ICON,
    appIconIndex: 0,
    relaunchCommand: `"${process.execPath}" "${APP_DIR}"`,
    relaunchDisplayName: 'mtos',
  });
  win.loadFile(path.join(APP_DIR, 'src', 'index.html'));
  win.on('closed', () => {
    win = null;
  });
  applyPin();
  // Windows can drop "on top" when a window is minimized and brought back, so
  // it is set again each time.
  win.on('restore', applyPin);
  win.on('show', applyPin);
}

// ---- Settings: the pin, and the keys that approve a command --------------------
//
// renderer.ts shows them on the Settings page and does the approving itself
// (it has the screens). main.ts keeps them, saves them, keeps the window on
// top, and, when the keys should work anywhere, asks Windows for them.

let settings: Settings = { ...DEFAULTS };
let approveKeyActive = false; // Windows gave mtos the keys (only when they work anywhere)

// Pinned: mtos stays on top of every other window, even the taskbar, whatever
// you click. ("screen-saver" is the level that stays above the taskbar on
// Windows; the lower ones tuck under it.)
function applyPin(): void {
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(settings.pinned, 'screen-saver');
}

// When the keys should work in every program, Windows has to hand them to
// mtos; another program may already have them. Returns false then.
function registerApproveKey(next: Settings): boolean {
  globalShortcut.unregisterAll();
  approveKeyActive = false;
  if (!next.approveAnywhere || !next.approveKey) return true;
  try {
    approveKeyActive = globalShortcut.register(next.approveKey, () => sendToPage('approve:key'));
  } catch {
    approveKeyActive = false;
  }
  return approveKeyActive;
}

const settingsView = () => ({ ...settings, approveKeyActive, defaultApproveKey: DEFAULT_APPROVE_KEY, settleMs: APPROVE_SETTLE_MS });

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
// Each gets its own secret key, and is told its role. Returns false if it
// couldn't start (the pane then shows why).
function startProcess(
  id: number, cols: number, rows: number, role: Role, file: string, args: string[] | string, cwd: string,
  agent?: { env: Record<string, string>; endNonce: string; root: string },
  extraEnv: Record<string, string> = {},
): boolean {
  const key = randomBytes(16).toString('hex');
  // mtos's own variables are set here, never inherited (mtos itself might have
  // been started from an mtos pane). AGENT_TERMINAL_PROJECT is there only once
  // a project is open: without it, the send script says to open one.
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^AGENT_TERMINAL_/i.test(name)) env[name] = value;
  }
  let proc: pty.IPty;
  try {
    proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: {
        ...env,
        AGENT_TERMINAL_ROLE: role,
        AGENT_TERMINAL_KEY: key,
        ...(agent?.root ?? projectRoot ? { AGENT_TERMINAL_PROJECT: (agent?.root ?? projectRoot)! } : {}),
        ...(role === 'proctor' ? { AGENT_TERMINAL_SEND: sendRequestScript } : {}),
        ...agent?.env,
        ...extraEnv,
      },
    });
  } catch (err) {
    sendToPage('shell:output', id, `\r\nCould not start ${path.basename(file)}: ${(err as Error).message}\r\n`);
    return false; // the pane stays, showing the error, until you close it
  }
  let markExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const sh: Shell = {
    proc, exited, killed: false, role, key, agentRunning: !!agent, endNonce: agent?.endNonce, tail: '', checking: false, checkOutput: '',
  };
  shells.set(id, sh);

  // Everything this process prints goes to its pane. In a sub-agent's pane,
  // also watch for run-agent.ps1's signals.
  proc.onData((data) => {
    sendToPage('shell:output', id, data);
    if (sh.agentRunning) watchSignals(id, sh, data);
  });

  proc.onExit(({ exitCode }) => {
    if (shells.get(id) === sh) shells.delete(id);
    markExited();
    if (sh.replaced) return; // the Proctor moving to a new project: its pane stays
    // The page removes the pane, except a sub-agent's that was stopped or is
    // still running: that one stays until you close it, so you can read it.
    sendToPage('shell:exit', id, exitCode);
    const a = agentPanes.get(id);
    if (a && a.status === 'running' && !a.stopping) {
      // Its PowerShell ended while it was still running, and not because you stopped it.
      sendToPage('shell:output', id, '\r\n\x1b[90m-- its PowerShell ended while the sub-agent was running. Click × to close the pane. --\x1b[0m\r\n');
      void finishAgent(id, { exitCode: null, check: null, reason: 'its PowerShell ended while it was running' });
    } else if (a && (a.status === 'passed' || a.status === 'failed') && !a.keep) {
      if (a.claudeOpen) void closeClaude(id, a, 'closed'); // its PowerShell ended under its open Claude Code
      agentPanes.delete(id); // you typed exit in a finished sub-agent's pane: the page closes it
    }
    if (id === PROCTOR_ID) win?.close(); // the Proctor ending closes the window, as in step 1
  });
  return true;
}

// Reads run-agent.ps1's signals from a sub-agent pane's output.
function watchSignals(id: number, sh: Shell, data: string): void {
  if (sh.checking) sh.checkOutput = (sh.checkOutput + data).slice(-65536);
  sh.tail = (sh.tail + data).slice(-1024);
  if (!sh.checking) {
    for (const m of sh.tail.matchAll(CHECK_START)) {
      if (m[1] !== sh.endNonce) continue;
      sh.checking = true;
      sh.checkOutput = sh.tail.slice(m.index! + m[0].length);
      break;
    }
  }
  for (const m of sh.tail.matchAll(AGENT_ENDED)) {
    if (m[1] !== sh.endNonce) continue;
    sh.agentRunning = false;
    if (sh.checking) {
      const cut = sh.checkOutput.lastIndexOf(m[0]);
      if (cut >= 0) sh.checkOutput = sh.checkOutput.slice(0, cut);
    }
    sh.checking = false;
    sh.tail = '';
    if (m[2] === 'folder-changed') notStartedAtLastLook(id);
    else void finishAgent(id, { exitCode: m[2] === 'none' ? null : Number(m[2]), check: m[3] ?? 'none', output: sh.checkOutput });
    return;
  }
}

// ---- Sub-agents: queue, start, end, stop -------------------------------------------

const runningCount = () => [...agentPanes.values()].filter((a) => a.status === 'starting' || a.status === 'running').length;

function setStatus(id: number, a: AgentPane, status: AgentStatus): void {
  a.status = status;
  if (status !== 'starting') sendToPage('agent:status', id, status);
  if (status === 'queued' || status === 'running') {
    writeResult(a.root, a.request.file, { status, name: a.request.name, ...(a.sessionId ? { sessionId: a.sessionId } : {}) });
  }
}

// Starts queued sub-agents while fewer than MAX_RUNNING are running.
function startNextQueued(): void {
  while (!quitting && runningCount() < MAX_RUNNING && queue.length > 0) void launchAgent(queue.shift()!);
}

// Starts one sub-agent: notes the state of its paths, looks at its folder one
// last time, writes its launcher and task file, and starts its PowerShell.
async function launchAgent(id: number): Promise<void> {
  const a = agentPanes.get(id);
  if (!a || a.status !== 'queued' || !claudePath) return;
  setStatus(id, a, 'starting');
  a.before = await changesIn(gitPath, a.root, a.request.owns);
  if (a.stopping) return; // stopped while it was being started: stopAgent() writes the result

  // The last look at its folder, right before it starts: it must still be the
  // same real folder, inside the project (see folderStillTheSame). If not,
  // nothing runs, and the pane the page made for it goes away.
  const changed = folderStillTheSame(a.root, a.request);
  if (changed) {
    agentPanes.delete(id);
    writeResult(a.root, a.request.file, { status: 'rejected', name: a.request.name, reasons: [`not started: ${changed}`] });
    sendToPage('shell:exit', id, null);
    tellNotStarted(win, a.request.name, changed);
    startNextQueued();
    return;
  }
  let launch: ReturnType<typeof prepareAgent>;
  a.sessionId ??= randomUUID();
  const since = Date.now(); // its transcript lines from now on are this run's
  try {
    launch = prepareAgent(a.request, claudePath, a.root, { sessionId: a.sessionId, resume: a.resume, message: a.message });
  } catch (err) {
    sendToPage('shell:output', id, `\r\nCould not prepare the sub-agent: ${(err as Error).message}\r\n`);
    a.status = 'running';
    void finishAgent(id, { exitCode: null, check: null, reason: (err as Error).message });
    return;
  }
  a.started = new Date().toISOString();
  // The arguments are the app's own paths; run-agent.ps1 reads the task itself.
  // It starts in the folder's real path, just checked.
  const ok = startProcess(id, a.cols, a.rows, 'subagent', 'powershell.exe', toWindowsCommandLine(launch.args), a.request.folder, {
    env: launch.env,
    endNonce: launch.endNonce,
    root: a.root,
  });
  setStatus(id, a, 'running');
  if (!ok) {
    void finishAgent(id, { exitCode: null, check: null, reason: 'its PowerShell could not start' });
    return;
  }
  // Its session exists from now on: any later start continues it, and mtos
  // remembers it (outside the project) so the Proctor can ask to reopen it.
  a.resume = true;
  const r = a.request;
  rememberSession(sessionsFile(), {
    project: a.root, request: r.file, name: r.name, sessionId: a.sessionId, folder: r.folder, owns: r.owns, readOnly: r.readOnly, model: r.model, check: r.check, started: a.started,
  });
  // Its transcript says when it is done (transcript.ts).
  a.unwatch?.();
  a.unwatch = watchTranscript({ projects: projectsFolder(), cwd: r.folder, sessionId: a.sessionId, since }, (turn) => void agentDone(id, turn));
}

// The sub-agent said its task is done: a turn of its ended with the done line
// (transcript.ts), and its Claude Code is still open. mtos runs its check now
// (the same command, from the project's top folder), writes its result and
// summary, and frees its place among the running ones, so the next queued one
// starts. It keeps its paths while its Claude Code is open. If matt has it do
// more and it says done again, the check runs again and the result is rewritten.
async function agentDone(id: number, turn: DoneTurn): Promise<void> {
  const a = agentPanes.get(id);
  if (!a || a.stopping || !(a.status === 'running' || a.claudeOpen) || !shells.get(id)?.agentRunning) return;
  if (a.doneBusy) {
    a.doneAgain = turn;
    return;
  }
  a.doneBusy = true;
  try {
    for (let next: DoneTurn | null = turn; next; next = a.doneAgain) {
      a.doneAgain = null;
      a.said = next.text;
      a.claudeOpen = true;
      const ran = a.request.check ? await runCheck(a, a.request.check) : null;
      // Stopped, closed, or its Claude Code exited meanwhile: that outcome wins.
      if (a.stopping || agentPanes.get(id) !== a || !a.claudeOpen || !shells.get(id)?.agentRunning) break;
      await finishAgent(id, { exitCode: null, check: ran ? ran.result : 'none', output: ran?.output, done: true });
    }
  } finally {
    a.doneBusy = false;
  }
}

// Runs a done sub-agent's check, as run-agent.ps1 does after claude exits: in
// Command Prompt without its AutoRun settings, from the project's top folder,
// stopped (with everything it started) after CHECK_TIMEOUT_SECONDS.
// Result: passed, failed:<code>, timeout or error, and its last output.
function runCheck(a: AgentPane, command: string): Promise<{ result: string; output: string }> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^AGENT_TERMINAL_/i.test(name)) delete env[name];
    let output = '';
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', `"${command}"`], {
        cwd: a.root, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve({ result: 'error', output: '' });
      return;
    }
    a.checkChild = child;
    const keep = (data: Buffer) => {
      output = (output + data.toString('utf8')).slice(-65536);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killTree(child.pid);
    }, CHECK_TIMEOUT_SECONDS * 1000);
    const done = (result: string) => {
      clearTimeout(timer);
      if (a.checkChild === child) a.checkChild = null;
      resolve({ result, output });
    };
    child.on('error', () => done('error'));
    child.on('close', (code) => done(timedOut ? 'timeout' : code === 0 ? 'passed' : `failed:${code ?? -1}`));
  });
}

// Ends a running check of a done sub-agent, and everything it started.
function killCheck(a: AgentPane): void {
  const child = a.checkChild;
  a.checkChild = null;
  if (child?.pid) void killTree(child.pid);
}

// Closes a done sub-agent's Claude Code, which was still open: its Stop
// button, its pane closing, another project or mode, or mtos closing. Its
// result (passed or failed) stays; it now says its Claude Code is closed, and
// its paths are free. After Stop the pane stays, and Reopen continues it.
async function closeClaude(id: number, a: AgentPane, why: StopReason): Promise<void> {
  if (!a.claudeOpen) return;
  a.claudeOpen = false;
  a.keep = why === 'stop';
  a.unwatch?.();
  a.unwatch = null;
  killCheck(a);
  const sh = shells.get(id);
  if (sh) {
    sh.agentRunning = false;
    await killTree(sh.proc.pid);
    if (!sh.killed) {
      sh.killed = true;
      try {
        sh.proc.kill();
      } catch {
        // Already gone.
      }
    }
    await Promise.race([sh.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  }
  if (why === 'stop') {
    sendToPage('shell:output', id, `\r\n\x1b[90m-- its Claude Code was closed; its result stays "${a.status}". Reopen continues it. --\x1b[0m\r\n`);
  }
  sendToPage('agent:status', id, a.status, false);
  if (a.lastResult) {
    a.lastResult = { ...a.lastResult, claudeOpen: false };
    writeResult(a.root, a.request.file, a.lastResult);
  }
  startNextQueued();
}

// Reopen, on an ended sub-agent's pane: the same pane, the same Claude Code
// conversation (claude --resume), the same folder, paths, model and limits.
// The checks that matter now run again: its folder must be the very same one,
// and no queued or running sub-agent may hold its paths. Your click is the
// approval. Like a new one, it waits in the queue if two are running.
async function reopenAgent(id: number): Promise<void> {
  const a = agentPanes.get(id);
  if (!a || isActive(a) || a.claudeOpen || a.reopening) return;
  const say = (text: string) => sendToPage('shell:output', id, `\r\n\x1b[90m-- ${text} --\x1b[0m\r\n`);
  const others = [...agentPanes.values()].filter((o) => o !== a && holdsPaths(o)).map((o) => o.request);
  const overlap = ownsOverlap(a.root, a.request.owns, [...others, ...[...approved.values()].map((e) => e.request)]);
  const problem = !a.sessionId || !a.resume ? 'it never started, so there is no conversation to continue'
    : a.root !== projectRoot ? 'another project is open now'
    : mode !== 'proctor' ? 'sub-agents are off in Terminal mode'
    : !claudePath ? 'claude.exe was not found'
    : overlap.length > 0 ? `${overlap[0]}, which is queued, running or still open`
    : folderStillTheSame(a.root, a.request);
  if (problem) {
    say(`can't reopen: ${problem}`);
    return;
  }
  a.reopening = true;
  // Its old PowerShell (the prompt left after it ended) goes, quietly: the
  // pane stays, keeping what it showed.
  const sh = shells.get(id);
  if (sh) {
    sh.replaced = true;
    sh.agentRunning = false;
    await killTree(sh.proc.pid);
    if (!sh.killed) {
      sh.killed = true;
      try {
        sh.proc.kill();
      } catch {
        // Already gone.
      }
    }
    await Promise.race([sh.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  }
  Object.assign(a, { status: 'queued', stopping: null, before: null, started: null, message: '', reopening: false, keep: false, said: null, lastResult: null });
  say(`reopening ${a.request.name}: its conversation continues where it left off`);
  // A new PowerShell clears the screen when it starts: first scroll what the
  // pane showed up into its scrollback, so it is kept.
  sendToPage('shell:output', id, '\r\n'.repeat(Math.max(1, a.rows)));
  if (quitting || runningCount() >= MAX_RUNNING) {
    queue.push(id);
    setStatus(id, a, 'queued');
    say(`queued: it starts by itself when one of the ${MAX_RUNNING} running sub-agents ends`);
  } else {
    void launchAgent(id);
  }
}

interface Outcome {
  exitCode: number | null; // claude's, or null if it never ran or never exited by itself
  check: string | null; // run-agent.ps1's check result ('stopped' if you stopped it mid-run), or null
  output?: string; // what the check printed
  reason?: string; // why it failed, if it wasn't claude or the check
  stopped?: StopReason;
  done?: boolean; // it said its task is done; claude is still open (check: from runCheck)
}

const STOP_WHY: Record<StopReason, string> = {
  stop: 'you stopped it',
  closed: 'its pane was closed while it was running',
  quit: 'mtos was closed while it was running',
  switch: 'another project was opened while it was running',
  mode: 'Terminal mode was turned on while it was running',
};

// A sub-agent has ended: decides passed, failed or stopped, tells the page,
// starts the next queued one, and writes the result and the summary.
async function finishAgent(id: number, o: Outcome): Promise<void> {
  const a = agentPanes.get(id);
  if (!a || (!isActive(a) && !a.claudeOpen && !(o.stopped && a.status === 'stopped'))) return;
  const finish = ++a.finishes;
  const root = a.root;
  const req = a.request;
  const checkFailed = o.check && /^failed:/.test(o.check) ? Number(o.check.slice('failed:'.length)) : null;
  const checkWhy = o.check === 'timeout' ? `its check took longer than ${CHECK_TIMEOUT_SECONDS} seconds and was stopped`
    : checkFailed !== null ? `its check failed (exit code ${checkFailed})` : o.check === 'error' ? 'its check could not be run' : 'its check did not run';
  let status: 'passed' | 'failed' | 'stopped';
  let why: string;
  if (o.stopped) {
    status = 'stopped';
    why = STOP_WHY[o.stopped];
  } else if (o.done) {
    status = !req.check || o.check === 'passed' ? 'passed' : 'failed';
    why = !req.check ? 'it said its task is done (it had no check)'
      : o.check === 'passed' ? 'it said its task is done, and its check succeeded' : `it said its task is done, but ${checkWhy}`;
  } else if (o.exitCode === null) {
    status = 'failed';
    why = o.reason ?? 'Claude Code did not start';
  } else if (o.exitCode !== 0) {
    status = 'failed';
    why = `Claude Code exited with code ${o.exitCode}`;
  } else if (!req.check) {
    status = 'passed';
    why = 'Claude Code exited normally (it had no check)';
  } else if (o.check === 'passed') {
    status = 'passed';
    why = 'Claude Code exited normally and its check succeeded';
  } else {
    status = 'failed';
    why = checkWhy;
  }
  // Done: its Claude Code stays open. Otherwise it has exited (or was stopped).
  a.claudeOpen = !!o.done;
  if (!o.done) {
    a.unwatch?.();
    a.unwatch = null;
    killCheck(a);
  }
  if (a.status !== 'stopped') {
    a.status = status;
    sendToPage('agent:status', id, status, a.claudeOpen);
  }
  startNextQueued();

  // The check, in words.
  const checkResult = !req.check ? null : o.stopped ? (o.check === 'stopped' ? 'stopped while it ran' : 'not run (stopped)')
    : o.check === 'passed' ? 'passed' : o.check === 'timeout' ? 'timed out' : checkFailed !== null ? 'failed' : o.check === 'error' ? 'could not be run'
      : o.check === 'skipped' || o.exitCode !== 0 ? 'skipped (Claude Code did not exit normally)' : 'not run';
  const check = req.check
    ? { command: req.check, result: checkResult!, exitCode: o.check === 'passed' ? 0 : checkFailed, output: plainTail(o.output ?? '') }
    : null;

  const after = await changesIn(gitPath, root, req.owns);
  // It ended another way while git was asked (it said done, then exited at
  // once): the later outcome writes the result.
  if (finish !== a.finishes) return;
  const ended = new Date().toISOString();
  const shown = req.owns.map((p) => path.relative(root, p).split(path.sep).join('/') || '.');
  const summary = writeSummary(root, req.file, {
    name: req.name, status, why, exitCode: o.exitCode, check, readOnly: req.readOnly, owns: shown, before: a.before, after, started: a.started, ended,
    said: a.said, claudeOpen: a.claudeOpen,
  });
  a.lastResult = {
    status,
    name: req.name,
    why,
    ...(a.sessionId ? { sessionId: a.sessionId } : {}),
    exitCode: o.exitCode,
    claudeOpen: a.claudeOpen,
    ...(a.said !== null ? { said: a.said } : {}),
    ...(o.reason ? { reasons: [o.reason] } : {}),
    check,
    changes: { files: after.files, stat: after.stat, ...(after.error ? { error: after.error } : {}), alreadyChangedAtStart: a.before?.files ?? [] },
    summary,
  };
  // Not if it was closed while the changes were read: closeClaude wrote that.
  if (!o.done || a.claudeOpen) writeResult(root, req.file, a.lastResult);
  else writeResult(root, req.file, (a.lastResult = { ...a.lastResult, claudeOpen: false }));
}

// run-agent.ps1's own last look found the folder changed in the moment between
// the app's check and its PowerShell starting, so claude never ran. The pane
// stays, showing what changed.
function notStartedAtLastLook(id: number): void {
  const a = agentPanes.get(id);
  if (!a) return;
  const reason = 'its folder changed in the moment before claude started (its pane says how)';
  a.status = 'failed';
  sendToPage('agent:status', id, 'failed');
  writeResult(a.root, a.request.file, { status: 'rejected', name: a.request.name, reasons: [`not started: ${reason}`] });
  tellNotStarted(win, a.request.name, reason);
  startNextQueued();
}

// Ends a process and everything it started (its whole process tree), with
// Windows' own taskkill. Waits until taskkill has finished.
function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 10000 }, () => resolve());
  });
}

// Stops a queued or running sub-agent: a queued one never starts; a running
// one's whole process tree is ended (its PowerShell, claude and everything
// claude started, or its check). Its pane stays, marked "stopped".
async function stopAgent(id: number, why: StopReason): Promise<void> {
  const a = agentPanes.get(id);
  if (a && !isActive(a) && a.claudeOpen) return closeClaude(id, a, why);
  if (!a || !isActive(a) || a.stopping) return;
  a.stopping = why;
  const index = queue.indexOf(id);
  if (index >= 0) queue.splice(index, 1);
  a.status = 'stopped';
  sendToPage('agent:status', id, 'stopped'); // before the kill, so the page keeps the pane
  const sh = shells.get(id);
  const inCheck = !!sh?.checking; // stopped while its check was running
  const checkOutput = sh?.checkOutput ?? '';
  if (sh) {
    sh.agentRunning = false;
    sh.checking = false;
    await killTree(sh.proc.pid);
    if (!sh.killed) {
      sh.killed = true;
      try {
        sh.proc.kill();
      } catch {
        // Already gone.
      }
    }
    await Promise.race([sh.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  }
  if (why === 'stop' || why === 'switch' || why === 'mode') {
    const what = sh ? 'this sub-agent and everything it started were ended' : 'it never started';
    const because = why === 'switch' ? ', because another project was opened' : why === 'mode' ? ', because Terminal mode was turned on' : '';
    sendToPage('shell:output', id, `\r\n\x1b[90m-- stopped${because}: ${what}. Click \u00d7 to close the pane. --\x1b[0m\r\n`);
  }
  await finishAgent(id, { exitCode: inCheck ? 0 : null, check: inCheck ? 'stopped' : null, output: checkOutput, stopped: why });
}

// Gets an approved sub-agent ready to start: writes the launcher script and
// the task file, and returns the PowerShell command and the pane's extras.
// The task travels only inside the task file, never on a command line here.
function prepareAgent(request: AgentRequest, claude: string, root: string, run: { sessionId: string; resume: boolean; message: string }) {
  const appFolder = path.join(root, '.agent-terminal');
  const tasksFolder = path.join(appFolder, 'tasks');
  fs.mkdirSync(tasksFolder, { recursive: true });
  const script = path.join(appFolder, 'run-agent.ps1');
  fs.writeFileSync(script, runAgentSource);

  const base = path.basename(request.file, '.json').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
  const taskFile = path.join(tasksFolder, `${base}-${randomBytes(4).toString('hex')}.json`);
  const body = Buffer.from(
    JSON.stringify({
      name: request.name,
      task: run.message, // empty when you reopen it: it just carries on
      sessionId: run.sessionId,
      resume: run.resume, // true: --resume that session; false: start it with --session-id
      appendPrompt: DONE_PROMPT, // asks it to end with the done line (transcript.ts)
      readOnly: request.readOnly,
      model: request.model,
      folder: request.folder,
      check: request.check,
      checkFolder: root,
      checkTimeoutSeconds: CHECK_TIMEOUT_SECONDS,
      // Edits inside the paths you approved go through without asking; the
      // app's own folder in the project can't be edited at all (permissions.ts).
      allowEdits: request.readOnly ? [] : editRules(request.owns).rules,
      denyEdits: request.readOnly ? [] : protectRules(appFolder),
    }, null, 2) + '\n',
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
  const sh = shells.get(id);
  if (!sh) return Promise.resolve();
  if (!sh.killed) {
    sh.killed = true;
    sh.proc.kill();
  }
  return Promise.race([sh.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
}

// Only trust messages that come from our own window.
function fromOurWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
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
  const sh = shells.get(id);
  return sh && !sh.killed ? sh : undefined;
}

// ---- Messages from the page: panes ---------------------------------------------------

// A new pane starts in the open project, or in your home folder if none is open.
ipcMain.on('shell:start', (event, id: unknown, cols: unknown, rows: unknown) => {
  if (fromOurWindow(event) && isPaneId(id) && !shells.has(id) && !agentPanes.has(id) && isGridSize(cols, rows)) {
    const role = id === PROCTOR_ID ? firstPaneRole() : 'terminal';
    startProcess(id, cols as number, rows as number, role, 'powershell.exe', ['-NoLogo'], projectRoot ?? homeFolder());
  }
});

// An approved sub-agent's pane is ready. The page only passes on the ticket it
// was given; the command itself never leaves this process. It starts now, or
// waits in the queue if MAX_RUNNING sub-agents are already running.
ipcMain.on('shell:start-agent', (event, id: unknown, ticket: unknown, cols: unknown, rows: unknown) => {
  if (!fromOurWindow(event) || !isPaneId(id) || shells.has(id) || agentPanes.has(id) || !isGridSize(cols, rows)) return;
  const entry = typeof ticket === 'string' ? approved.get(ticket) : undefined;
  if (!entry || !claudePath || entry.root !== projectRoot) {
    sendToPage('shell:exit', id, null); // its ticket was cancelled (another project, or Terminal mode): the page removes the pane
    return;
  }
  approved.delete(ticket as string);
  const a: AgentPane = {
    request: entry.request, root: entry.root, status: 'queued', cols: cols as number, rows: rows as number, before: null, started: null, stopping: null,
    sessionId: entry.request.resume, resume: !!entry.request.resume, message: entry.request.task, reopening: false,
    claudeOpen: false, said: null, unwatch: null, doneBusy: false, doneAgain: null, checkChild: null, keep: false, lastResult: null, finishes: 0,
  };
  agentPanes.set(id, a);
  if (quitting || runningCount() >= MAX_RUNNING) {
    queue.push(id);
    setStatus(id, a, 'queued');
    sendToPage('shell:output', id, `\x1b[90mQueued: it starts by itself when one of the ${MAX_RUNNING} running sub-agents ends.\x1b[0m\r\n`);
  } else {
    void launchAgent(id);
  }
});

ipcMain.on('shell:input', (event, id: unknown, data: unknown) => {
  const sh = shellFor(event, id);
  if (sh && typeof data === 'string') sh.proc.write(data);
});

ipcMain.on('shell:resize', (event, id: unknown, cols: unknown, rows: unknown) => {
  if (!fromOurWindow(event) || !isPaneId(id) || !isGridSize(cols, rows)) return;
  const a = agentPanes.get(id);
  if (a) {
    a.cols = cols as number; // a queued sub-agent starts at its pane's latest size
    a.rows = rows as number;
  }
  const sh = shellFor(event, id);
  if (!sh) return;
  try {
    sh.proc.resize(cols as number, rows as number);
  } catch {
    // It ended a moment ago; its exit message is on the way.
  }
});

// The page sends this when a pane's close button is clicked. A sub-agent that
// is still queued or running is stopped (its whole process tree ends).
ipcMain.on('shell:kill', (event, id: unknown) => {
  if (!fromOurWindow(event) || !isPaneId(id)) return;
  const a = agentPanes.get(id);
  if (a && (isActive(a) || a.claudeOpen)) {
    void stopAgent(id, 'closed').finally(() => {
      agentPanes.delete(id);
      void killShell(id);
    });
    return;
  }
  agentPanes.delete(id);
  void killShell(id);
});

// The Stop button on a sub-agent's pane, and Stop all in the toolbar. Queued
// ones are taken out of the queue first, so none starts as the others end.
ipcMain.on('agent:stop', (event, id: unknown) => {
  if (fromOurWindow(event) && isPaneId(id)) void stopAgent(id, 'stop');
});

// Reopen, on an ended sub-agent's pane.
ipcMain.on('agent:reopen', (event, id: unknown) => {
  if (fromOurWindow(event) && isPaneId(id)) void reopenAgent(id);
});

ipcMain.on('agent:stop-all', (event) => {
  if (!fromOurWindow(event)) return;
  const active = [...agentPanes].filter(([, a]) => isActive(a));
  active.sort(([, x], [, y]) => (x.status === 'queued' ? 0 : 1) - (y.status === 'queued' ? 0 : 1));
  for (const [id] of active) void stopAgent(id, 'stop');
});

// ---- Proctor mode and Terminal mode -------------------------------------------------
//
// Proctor mode: the first pane is the Proctor, which may ask for sub-agents
// once a project is open. Terminal mode: every pane is a plain PowerShell, the
// first one included; no request is read and no sub-agent runs. The page
// remembers which one you chose, and tells main.ts before the first pane starts.

type Mode = 'proctor' | 'terminal';
let mode: Mode = 'proctor';
let projectName: string | null = null;
const firstPaneRole = (): Role => (mode === 'proctor' ? 'proctor' : 'terminal');
const firstPaneLabel = () => (mode === 'proctor' ? 'the Proctor' : 'Terminal 1');
const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// The gatekeeper runs only in Proctor mode with a project open.
async function updateGatekeeper(): Promise<void> {
  const root = projectRoot;
  const wanted = mode === 'proctor' && root !== null;
  if (!wanted && stopWatching) {
    stopWatching();
    stopWatching = null;
  }
  if (wanted && !stopWatching) {
    await excludeAppFolder(root, gitPath);
    stopWatching = startWatching(root);
  }
}

// Ends every sub-agent: no more requests are read, an approval window still
// open counts as Deny, approved ones that haven't started never do, and queued
// or running ones are stopped (their whole process trees).
async function endSubagents(why: 'switch' | 'mode'): Promise<void> {
  if (stopWatching) {
    stopWatching();
    stopWatching = null;
  }
  for (const child of win?.getChildWindows() ?? []) child.close(); // the approval window: closing it is Deny
  for (const [ticket, { request, root }] of approved) {
    approved.delete(ticket);
    writeResult(root, request.file, { status: 'rejected', name: request.name, reasons: [`not started: ${STOP_WHY[why].replace(/ while it was running$/, '')}`] });
  }
  const holding = [...agentPanes].filter(([, a]) => holdsPaths(a)).map(([id]) => id);
  await Promise.all(holding.map((id) => stopAgent(id, why)));
}

// The programs running in a pane's PowerShell right now (its child processes),
// such as claude.exe. Empty if it's just waiting at its prompt.
function programsRunningIn(pid: number): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Math.trunc(pid)}' | ForEach-Object { $_.Name }`],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        const names = err ? [] : String(stdout).split(/\r?\n/).map((n) => n.trim()).filter((n) => n && !/^(conhost|openconsole)\.exe$/i.test(n));
        resolve([...new Set(names)]);
      },
    );
  });
}

// What a project or mode change would end: sub-agents at work, and programs
// running in the first pane (its PowerShell restarts).
async function whatWouldEnd(stopsSubagents: boolean): Promise<string[]> {
  const lines: string[] = [];
  const agents = stopsSubagents ? [...[...agentPanes.values()].filter(isActive).map((a) => a.request.name), ...[...approved.values()].map((e) => e.request.name)] : [];
  if (agents.length) {
    lines.push(`Sub-agents still at work: ${agents.join(', ')}. They will be stopped, with everything they started, and their results will say "stopped".`);
  }
  const open = stopsSubagents ? [...agentPanes.values()].filter((a) => !isActive(a) && a.claudeOpen).map((a) => a.request.name) : [];
  if (open.length) {
    lines.push(`Done sub-agents whose Claude Code is still open: ${open.join(', ')}. Their Claude Code will be closed; their results stay.`);
  }
  const first = shells.get(PROCTOR_ID);
  const programs = first ? await programsRunningIn(first.proc.pid) : [];
  if (programs.length) {
    const label = firstPaneLabel();
    lines.push(`${label[0].toUpperCase()}${label.slice(1)} is running ${programs.join(', ')}. Its PowerShell restarts, which ends ${programs.length === 1 ? 'it' : 'them'}.`);
  }
  return lines;
}

// A question with two buttons: yes, and Cancel (which Enter and Esc pick).
async function confirm(title: string, message: string, detail: string, yes: string): Promise<boolean> {
  if (!win) return false;
  const { response } = await dialog.showMessageBox(win, { type: 'question', title, message, detail, buttons: [yes, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
  return response === 0;
}

// Restarts the first pane's PowerShell, in the open project (or your home
// folder) and in the current mode's role. Its pane stays; its screen is cleared.
async function restartFirstPane(note: string): Promise<void> {
  const sh = shells.get(PROCTOR_ID);
  if (!sh) return;
  const { cols, rows } = sh.proc;
  sh.replaced = true;
  sh.killed = true;
  await killTree(sh.proc.pid);
  try {
    sh.proc.kill();
  } catch {
    // Already gone.
  }
  await Promise.race([sh.exited, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  if (shells.get(PROCTOR_ID) === sh) shells.delete(PROCTOR_ID);
  sendToPage('shell:reset', PROCTOR_ID);
  // The new PowerShell prints the note itself, as its first line: a new
  // console paints its screen from the top, over anything written before it.
  // The note (which holds a folder's name) travels in an environment variable,
  // never in the command: PowerShell reads ' and the curly quotes alike as
  // quote marks, so a folder named it’s could end a quoted string and run
  // the rest of its name. A variable's value is only ever text.
  const say = "Write-Host ('-- ' + $env:MTOS_NOTE + ' --') -ForegroundColor DarkGray; Remove-Item Env:MTOS_NOTE";
  const args = toWindowsCommandLine(['-NoLogo', '-NoExit', '-Command', say]);
  startProcess(PROCTOR_ID, cols, rows, firstPaneRole(), 'powershell.exe', args, projectRoot ?? homeFolder(), undefined, { MTOS_NOTE: note });
}

// Puts the Proctor's rules in the open project when Proctor mode is turned on:
// written if there's no CLAUDE.md, asked about if it has its own (or an old copy).
async function rulesForProctorMode(root: string): Promise<{ done: string; file?: string } | null> {
  const check = await inspectProject(root, gitPath, rulesText());
  if (!check.ok || !check.path || check.rules === 'present') return null;
  let consent = check.rules === 'none';
  if (check.rules === 'missing' || check.rules === 'outdated') {
    const file = check.rulesFile ?? 'CLAUDE.md';
    consent = await confirm(
      'The Proctor’s rules',
      check.rules === 'missing' ? `Add the Proctor’s rules to ${file}?` : `Update the Proctor’s rules in ${file}?`,
      check.rules === 'missing'
        ? `${projectName ?? root} has its own ${file}. The rules tell the Proctor how to ask for sub-agents; they go at the end, and your own text stays as it is. Without them, the Proctor won’t know how to ask.`
        : `${file} has an older copy of the Proctor’s rules. Only that part changes.`,
      check.rules === 'missing' ? 'Add the rules' : 'Update the rules',
    );
  }
  try {
    return { done: applyRules(check.path, check, rulesText(), consent), file: check.rulesFile };
  } catch (err) {
    return { done: `failed: ${(err as Error).message}` };
  }
}

ipcMain.handle('settings:get', (event) => (fromOurWindow(event) ? settingsView() : null));

// Changes some settings ({ pinned }, { approveKey }, { approveAnywhere }).
// Every value is checked here, whatever the page sent. If Windows won't give
// mtos the keys, nothing changes and the answer says why.
ipcMain.handle('settings:set', (event, patch: unknown) => {
  if (!fromOurWindow(event) || !patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const p = patch as Record<string, unknown>;
  const next: Settings = { ...settings };
  if ('pinned' in p) {
    if (typeof p.pinned !== 'boolean') return null;
    next.pinned = p.pinned;
  }
  if ('approveAnywhere' in p) {
    if (typeof p.approveAnywhere !== 'boolean') return null;
    next.approveAnywhere = p.approveAnywhere;
  }
  if ('approveKey' in p) {
    const problem = p.approveKey === null ? null : keyComboProblem(p.approveKey);
    if (problem) return { ok: false, message: problem, settings: settingsView() };
    next.approveKey = p.approveKey as string | null;
  }
  if (next.approveKey !== settings.approveKey || next.approveAnywhere !== settings.approveAnywhere) {
    if (!registerApproveKey(next)) {
      registerApproveKey(settings); // the old keys back
      return {
        ok: false,
        message: `Windows wouldn\u2019t give mtos ${next.approveKey}: another program already uses those keys. Pick others, or let them work only while mtos is in front.`,
        settings: settingsView(),
      };
    }
  }
  settings = next;
  applyPin();
  try {
    saveSettings(settingsFile(), settings);
  } catch (err) {
    return { ok: true, message: `Changed, but mtos couldn\u2019t save it for next time: ${(err as Error).message}`, settings: settingsView() };
  }
  return { ok: true, settings: settingsView() };
});

ipcMain.handle('mode:set', async (event, next: unknown) => {
  if (!fromOurWindow(event) || (next !== 'proctor' && next !== 'terminal')) return null;
  if (next === mode) return { ok: true, mode };
  if (opening) return { ok: false, mode, message: 'Wait until the project has opened.' };
  opening = true;
  try {
    if (!shells.has(PROCTOR_ID)) {
      // Before the first pane starts (the page tells the saved mode first).
      if (next === 'terminal') await endSubagents('mode');
      mode = next;
      await updateGatekeeper();
      return { ok: true, mode };
    }
    const ending = await whatWouldEnd(next === 'terminal');
    if (ending.length) {
      const what = next === 'terminal' ? 'Terminal mode: every pane becomes a plain PowerShell, and sub-agents are off.' : 'Proctor mode: the first pane becomes the Proctor.';
      if (!(await confirm('Switch mode?', `Switch to ${next === 'terminal' ? 'Terminal' : 'Proctor'} mode?`, [what, ...ending].join('\n\n'), 'Switch'))) {
        return { ok: false, cancelled: true, mode };
      }
    }
    if (next === 'terminal') await endSubagents('mode');
    mode = next;
    const rules = mode === 'proctor' && projectRoot ? await rulesForProctorMode(projectRoot) : null;
    await updateGatekeeper();
    await restartFirstPane(
      mode === 'proctor'
        ? `Proctor mode: this pane is the Proctor${projectRoot ? `, in ${projectRoot}` : '. Open a project (the house, top left) to use sub-agents'}`
        : 'Terminal mode: this pane is a plain PowerShell. Sub-agents are off',
    );
    return { ok: true, mode, rulesDone: rules?.done ?? null, rulesFile: rules?.file ?? null };
  } finally {
    opening = false;
  }
});

// ---- Messages from the page: the project ---------------------------------------------

// What the Projects page needs: a project given at launch, the open one, the
// mode, and the recent projects.
ipcMain.handle('project:info', (event) => {
  if (!fromOurWindow(event)) return null;
  return {
    preset: presetProject,
    open: projectRoot,
    name: projectName,
    home: homeFolder(),
    mode,
    recents: loadRecents(recentFile()).filter((r) => r.exists),
  };
});

// "Choose a folder...": Windows' own folder picker.
ipcMain.handle('project:choose', async (event) => {
  if (!fromOurWindow(event) || !win) return null;
  const result = await dialog.showOpenDialog(win, { title: 'Open a project folder', properties: ['openDirectory'] });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

// Checks a folder without changing anything.
ipcMain.handle('project:check', async (event, folder: unknown) => {
  if (!fromOurWindow(event)) return null;
  return inspectProject(folder, gitPath, rulesText());
});

// You clicked "Run git init here".
ipcMain.handle('project:git-init', async (event, folder: unknown) => {
  if (!fromOurWindow(event)) return null;
  const check = await inspectProject(folder, gitPath, rulesText());
  if (check.ok || !check.canInit || !check.path) return check;
  const error = await initRepo(check.path, gitPath);
  if (error) return { ...check, message: `git init failed: ${error}` };
  return inspectProject(folder, gitPath, rulesText());
});

// Opens a project: checks it again, and asks first if that would stop
// sub-agents or end a program running in the first pane. In Proctor mode it
// puts the Proctor's rules in place (adding them to an existing CLAUDE.md
// only if addRules is true) and watches for the Proctor's requests. The first
// pane's PowerShell restarts in the project; other panes carry on.
ipcMain.handle('project:open', async (event, folder: unknown, addRules: unknown) => {
  if (!fromOurWindow(event)) return null;
  if (opening) return { ok: false, folder, message: 'A project is already being opened.' };
  opening = true;
  try {
    const check = await inspectProject(folder, gitPath, rulesText());
    if (!check.ok || !check.path) return check;
    if (projectRoot && samePath(projectRoot, check.path)) return { ...check, same: true };
    const name = check.name ?? check.path;
    const ending = await whatWouldEnd(true);
    if (ending.length && !(await confirm('Open another project?', `Open ${name}?`, [...ending, 'Other terminals keep running where they are.'].join('\n\n'), `Open ${name}`))) {
      return { ...check, ok: false, cancelled: true, message: `${name} was not opened.` };
    }
    let rulesDone: ReturnType<typeof applyRules> | null = null;
    if (mode === 'proctor') {
      try {
        rulesDone = applyRules(check.path, check, rulesText(), addRules === true);
      } catch (err) {
        return { ...check, ok: false, message: `Could not write the Proctor's rules: ${(err as Error).message}` };
      }
    }
    await endSubagents('switch');
    projectRoot = check.path;
    projectName = name;
    rememberProject(recentFile(), check.path, name);
    await updateGatekeeper();
    if (shells.has(PROCTOR_ID)) await restartFirstPane(`${firstPaneLabel() === 'Terminal 1' ? 'Terminal 1' : 'The Proctor'} now works in ${check.path}`);
    return { ...check, rulesDone };
  } finally {
    opening = false;
  }
});

// Watches <project>/.agent-terminal/requests/ for the Proctor's requests.
// Returns the function that stops watching.
function startWatching(root: string): () => void {
  return startGatekeeper({
    projectRoot: root,
    claudePath,
    getWindow: () => win,
    paneKeys: () => [...shells.values()].map((sh) => ({ key: sh.key, role: sh.role })),
    // Every sub-agent that holds its paths: queued, starting or running, done
    // with its Claude Code still open, and approved ones whose pane is still opening.
    runningAgents: () => [...[...agentPanes.values()].filter(holdsPaths).map((a) => a.request), ...[...approved.values()].map((e) => e.request)],
    // Every smaller pane on the page: terminals, sub-agents (a stopped one's
    // pane stays until you close it), and approved ones still opening.
    hasRoomForPane: () =>
      shells.size - (shells.has(PROCTOR_ID) ? 1 : 0) + [...agentPanes.keys()].filter((id) => !shells.has(id)).length + approved.size < MAX_SIDE_PANES,
    openAgent: (request) => {
      if (root !== projectRoot || mode !== 'proctor') {
        writeResult(root, request.file, { status: 'rejected', name: request.name, reasons: ['not started: the project or mode changed while the approval window was open'] });
        return;
      }
      const ticket = randomBytes(16).toString('hex');
      approved.set(ticket, { request, root });
      sendToPage('agent:open', { ticket, name: request.name, readOnly: request.readOnly, model: request.model });
    },
    findSession: (request) => findSession(sessionsFile(), root, request),
    // Still open: queued or running, or ended with its pane (and maybe its Claude Code) still there.
    sessionOpen: (sessionId) => [...agentPanes.values()].some((a) => a.sessionId === sessionId),
  });
}

// ---- Messages from the page: GitHub ----------------------------------------------------

let knownRepos = new Set<string>(); // the repos last listed: only these can be cloned
let lastCloneParent: string | null = null;
const BUSY = { ok: false, message: 'Another GitHub step is still running. Wait for it to finish.' };

// Your GitHub repos (or why they can't be listed, with the command that fixes it).
ipcMain.handle('github:repos', async (event) => {
  if (!fromOurWindow(event)) return null;
  const list = await listRepos(findGh());
  if (list.state === 'ok') knownRepos = new Set(list.repos.map((r) => r.fullName));
  return list;
});

// "Clone and open": asks where to put it (Windows' folder picker), clones it
// into a new folder there, named after the repo. The page then opens it.
ipcMain.handle('github:clone', async (event, fullName: unknown) => {
  if (!fromOurWindow(event) || !win) return null;
  if (!isFullName(fullName) || !knownRepos.has(fullName)) return { ok: false, message: 'That repo isn’t in your list any more. Click Refresh and try again.' };
  const gh = findGh();
  if (!gh) return { ok: false, message: `GitHub CLI (gh) isn’t installed. Install it with: ${INSTALL_GH}` };
  if (githubBusy) return BUSY;
  githubBusy = true;
  try {
    const picked = await dialog.showOpenDialog(win, {
      title: `Where should ${fullName} go? It gets its own folder inside the one you pick.`,
      buttonLabel: 'Clone here',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: lastCloneParent ?? (projectRoot ? path.dirname(projectRoot) : homeFolder()),
    });
    const parent = picked.canceled ? null : picked.filePaths[0];
    if (!parent) return { ok: false, cancelled: true };
    if (parent.startsWith('\\\\')) return { ok: false, message: 'mtos doesn’t clone into network folders (\\\\server\\share). Pick a folder on this computer.' };
    const dest = path.join(parent, cloneFolderName(fullName)!);
    if (fs.existsSync(dest)) return { ok: false, message: `${dest} already exists. Pick another place, or open that folder with Choose a folder…` };
    lastCloneParent = parent;
    const r = await cloneRepo(gh, fullName, parent, dest);
    if (r.code !== 0) {
      return { ok: false, message: r.timedOut ? 'Cloning took longer than 15 minutes and was stopped.' : `Cloning failed: ${lastLines(r.stderr) || `exit code ${r.code}`}` };
    }
    return { ok: true, folder: dest };
  } finally {
    githubBusy = false;
  }
});

// The open project's remotes, branch, and what isn't pushed. git alone,
// nothing fetched.
ipcMain.handle('github:status', async (event) => {
  if (!fromOurWindow(event)) return null;
  const root = projectRoot;
  if (!root) return { state: 'no-project' };
  if (!gitPath) return { state: 'error', message: 'git.exe wasn’t found on PATH.' };
  const s = await repoState(gitPath, root);
  if (!s.ok) return { state: 'error', message: s.message };
  return {
    state: 'ok',
    name: projectName,
    root,
    hasCommits: s.hasCommits,
    commits: s.commits,
    branch: s.branch,
    remotes: s.remotes.map((r) => ({ name: r.name, url: redactUrl(r.push), github: r.github ? `${r.github.owner}/${r.github.name}` : null })),
    upstream: s.upstream ? { name: s.upstream.short, gone: s.upstream.gone } : null,
    ahead: s.ahead,
    behind: s.behind,
    notOnAnyRemote: s.notOnAnyRemote,
    suggestedName: suggestRepoName(path.basename(root)),
    gh: findGh() !== null,
  };
});

// Push: the branch goes to its upstream, or to the remote you picked. Always
// confirmed first, with the repository, private or public, and the branch.
ipcMain.handle('github:push', async (event, remote: unknown) => {
  if (!fromOurWindow(event) || !win) return null;
  const root = projectRoot;
  if (!root || !gitPath) return { ok: false, message: 'Open a project first.' };
  if (githubBusy) return BUSY;
  githubBusy = true;
  try {
    const s = await repoState(gitPath, root);
    if (!s.ok) return { ok: false, message: s.message };
    const t = pushTarget(s, typeof remote === 'string' ? remote : null);
    if ('error' in t) return { ok: false, message: t.error };
    const r = s.remotes.find((x) => x.name === t.remote)!;
    const repo = r.github ? `${r.github.owner}/${r.github.name}` : redactUrl(r.push);
    const visibility = r.github ? await repoVisibility(findGh(), r.github.owner, r.github.name) : 'unknown: it isn’t a GitHub repository';
    const yes = await confirm(r.github ? 'Push to GitHub?' : 'Push?', `Push ${t.localBranch} to ${repo}?`, [
      `Repository: ${repo}`,
      `Visibility: ${visibility}`,
      `Branch: ${t.localBranch} → ${t.remote}/${t.remoteBranch}`,
      `Commits it doesn’t have yet: ${t.commits} (as of the last time git talked to it)`,
      `Remote: ${t.remote}, ${redactUrl(r.push)}`,
      ...(t.setUpstream ? [`mtos also links ${t.localBranch} to ${t.remote}/${t.remoteBranch}, so next time it can tell what isn’t pushed.`] : []),
    ].join('\n'), 'Push');
    if (!yes) return { ok: false, cancelled: true, message: 'Nothing was pushed: you chose Cancel.' };
    if (projectRoot !== root) return { ok: false, message: 'Another project was opened meanwhile. Nothing was pushed.' };
    const result = await pushBranch(gitPath, root, t);
    if (result.code !== 0) return { ok: false, message: `The push failed. git said:\n${lastLines(result.stderr, 10, '\n') || `exit code ${result.code}`}` };
    return { ok: true, message: `Pushed ${t.localBranch} to ${t.remote}/${t.remoteBranch}.` };
  } finally {
    githubBusy = false;
  }
});

// "Create GitHub repo and push", for a project with no remote. Confirmed
// first, with the new repository's full name, private or public, and the branch.
ipcMain.handle('github:create', async (event, name: unknown, visibility: unknown) => {
  if (!fromOurWindow(event) || !win) return null;
  const root = projectRoot;
  if (!root || !gitPath) return { ok: false, message: 'Open a project first.' };
  const problem = repoNameProblem(name);
  if (problem) return { ok: false, message: problem };
  if (visibility !== 'private' && visibility !== 'public') return { ok: false, message: 'Choose Private or Public.' };
  const gh = findGh();
  if (!gh) return { ok: false, message: `GitHub CLI (gh) isn’t installed. Install it with: ${INSTALL_GH}. Then sign in with: ${SIGN_IN_GH}` };
  if (githubBusy) return BUSY;
  githubBusy = true;
  try {
    const s = await repoState(gitPath, root);
    if (!s.ok) return { ok: false, message: s.message };
    if (s.remotes.length) return { ok: false, message: 'This project already has a remote, so mtos won’t add another. Push to it instead.' };
    if (!s.hasCommits) return { ok: false, message: 'There are no commits to push yet: commit something first.' };
    if (!s.branch) return { ok: false, message: 'This project isn’t on a branch (a "detached HEAD"): switch to a branch first.' };
    const who = await ghLogin(gh);
    if ('problem' in who) {
      const p = who.problem;
      return { ok: false, message: p.state === 'signed-out' ? `GitHub CLI isn’t signed in. Sign in with: ${SIGN_IN_GH}` : p.state === 'error' ? `GitHub CLI: ${p.message}` : 'GitHub CLI isn’t ready.' };
    }
    const full = `${who.login}/${name as string}`;
    const yes = await confirm('Create a GitHub repository?', `Create ${full} on GitHub and push ${s.branch} to it?`, [
      `Repository: ${full} (new)`,
      `Visibility: ${visibilityLabel(visibility)}`,
      `Branch: ${s.branch} (${s.commits} commit${s.commits === 1 ? '' : 's'})`,
      `This also adds a remote named origin to ${projectName ?? root}, pointing at the new repository.`,
    ].join('\n'), 'Create and push');
    if (!yes) return { ok: false, cancelled: true, message: 'Nothing was created: you chose Cancel.' };
    if (projectRoot !== root) return { ok: false, message: 'Another project was opened meanwhile. Nothing was created.' };
    const r = await createRepo(gh, root, name as string, visibility);
    if (r.code !== 0) return { ok: false, message: `GitHub CLI couldn’t do it. It said:\n${lastLines(r.stderr, 10, '\n') || `exit code ${r.code}`}` };
    return { ok: true, message: `Created ${full} (${visibility}) and pushed ${s.branch} to it.` };
  } finally {
    githubBusy = false;
  }
});

// Windows groups the app's window under this ID, the same one the mtos
// shortcut carries (scripts/make-shortcut.cjs), so the taskbar shows the mtos
// icon and name, and a pinned shortcut reopens the app.
app.setAppUserModelId(APP_ID);

app.whenReady().then(() => {
  // No menu bar. Its shortcuts (Ctrl+C, Ctrl+V, Ctrl+A, Ctrl+R, Ctrl+W...)
  // would steal keys that belong to PowerShell.
  Menu.setApplicationMenu(null);
  settings = loadSettings(settingsFile());
  registerApproveKey(settings); // if Windows says no, the Settings page says so
  createWindow();
});

// Closing the window quits the app...
app.on('window-all-closed', () => {
  app.quit();
});

// ...but the app holds the door until every process is gone, so no
// powershell.exe or claude.exe is left behind in Task Manager. Running
// sub-agents are stopped first (their whole process trees), and their results
// say "stopped".
app.on('will-quit', (event) => {
  globalShortcut.unregisterAll(); // the keys go back to Windows
  const active = [...agentPanes].filter(([, a]) => holdsPaths(a)).map(([id]) => id);
  if (quitting || (shells.size === 0 && active.length === 0)) return;
  quitting = true;
  event.preventDefault();
  queue.length = 0;
  const stops = Promise.all(active.map((id) => stopAgent(id, 'quit')));
  Promise.race([stops, new Promise<void>((resolve) => setTimeout(resolve, 8000))])
    .then(() => Promise.all([...shells.keys()].map(killShell)))
    .then(() => app.quit());
});
