// requests.ts: the gatekeeper for sub-agent requests.
//
// The Proctor asks for a sub-agent in two steps: it writes the request as a
// draft, then runs send-request.ps1, which signs it with the Proctor's secret
// key and puts the signed file in <project>/.agent-terminal/requests/. The key
// itself is never written anywhere: the file holds only a signature, which is
// worthless for any other request. Once a second the gatekeeper looks in that
// folder and handles each file in turn:
//   1. read it (and delete it, so it can never be handled twice);
//   2. check whose key signed it, then run every other check;
//   3. if any check fails, write the reasons to .agent-terminal/results/
//      and open nothing;
//   4. otherwise ask you in a dialog, and only on Approve open the sub-agent.

import { createHmac, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';

// A request that passed every check.
export interface AgentRequest {
  file: string; // the request's file name, e.g. "fix-tests.json"
  name: string;
  task: string;
  folder: string; // absolute path, inside the project
  owns: string[]; // absolute paths, inside the project
  readOnly: boolean;
  model: string | null; // a model name for claude's --model, or null for its default
}

// Who a key belongs to. Every pane's process gets its own secret key.
export type KeyOwner = 'proctor' | 'terminal' | 'subagent' | undefined;

export interface GatekeeperOptions {
  projectRoot: string; // absolute, with links already resolved
  claudePath: string | null; // claude.exe, or null if it wasn't found
  getWindow(): BrowserWindow | null;
  paneKeys(): { key: string; role: Exclude<KeyOwner, undefined> }[]; // every open pane's key
  // (The keys never leave main.ts and the panes' own processes.)
  runningAgents(): AgentRequest[]; // includes approved ones whose pane is still opening
  hasRoomForPane(): boolean;
  openAgent(request: AgentRequest): void;
}

const MAX_AGENTS = 2;
const MAX_NAME_LENGTH = 40;
const MAX_TASK_LENGTH = 2000;
// Control characters could hide terminal escape codes in a pane's title or output.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL_CHARS_EXCEPT_LINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._\[\]-]{0,63}$/;

export function startGatekeeper(opts: GatekeeperOptions): void {
  const requestsDir = path.join(opts.projectRoot, '.agent-terminal', 'requests');
  fs.mkdirSync(requestsDir, { recursive: true });
  fs.mkdirSync(path.join(opts.projectRoot, '.agent-terminal', 'results'), { recursive: true });
  fs.mkdirSync(path.join(opts.projectRoot, '.agent-terminal', 'drafts'), { recursive: true }); // where the Proctor writes drafts

  // Every signed request's nonce, so a copy of one can never be used again.
  const usedNonces = new Set<string>();

  // One request at a time: while a dialog is open, new files wait their turn.
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const file of listRequests(requestsDir)) await handleRequest(opts, requestsDir, file, usedNonces);
    } finally {
      busy = false;
    }
  }, 1000);
}

// Which pane's key made this signature, if any. A signature is
// HMAC-SHA256(key, nonce + "\n" + body): it proves the sender knows the key
// without showing it, and it fits only this exact body and nonce.
export function signRequest(key: string, nonce: string, body: string): string {
  return createHmac('sha256', Buffer.from(key, 'utf8')).update(`${nonce}\n${body}`, 'utf8').digest('hex');
}

function whoSigned(keys: ReturnType<GatekeeperOptions['paneKeys']>, nonce: string, body: string, sig: string): KeyOwner {
  const given = Buffer.from(sig, 'hex');
  for (const { key, role } of keys) {
    const expected = Buffer.from(signRequest(key, nonce, body), 'hex');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return role;
  }
  return undefined;
}

function listRequests(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json')).sort();
  } catch {
    return [];
  }
}

async function handleRequest(opts: GatekeeperOptions, dir: string, file: string, usedNonces: Set<string>): Promise<void> {
  const full = path.join(dir, file);
  let raw: unknown;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile()) return;
    const text = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''); // PowerShell may add a BOM
    try {
      raw = JSON.parse(text);
    } catch {
      // Maybe it's still being written: look again next second, for up to 2 seconds.
      if (Date.now() - stat.mtimeMs < 2000) return;
      raw = undefined;
    }
    fs.rmSync(full);
  } catch {
    return; // gone or locked; look again next second
  }

  const { request, reasons, name } = checkRequest(opts, file, raw, usedNonces);
  if (!request) {
    writeResult(opts.projectRoot, file, { status: 'rejected', name, reasons });
    return;
  }
  if (!(await askToApprove(opts.getWindow(), request, opts.projectRoot))) {
    writeResult(opts.projectRoot, file, { status: 'denied', name });
    return;
  }
  opts.openAgent(request);
  writeResult(opts.projectRoot, file, { status: 'approved', name });
}

const NEVER_THE_KEY =
  'never write your key into a file or a request. Write the request as a draft and send it with send-request.ps1 (see CLAUDE.md): it signs the request without the key appearing anywhere';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Runs every check and collects every reason it fails, so the Proctor can
// fix them all at once.
function checkRequest(
  opts: GatekeeperOptions, file: string, raw: unknown, usedNonces: Set<string>,
): { request?: AgentRequest; reasons: string[]; name?: string } {
  if (raw === undefined) return { reasons: ['the file is not valid JSON'] };
  if (!isObject(raw)) return { reasons: ['the file is not a JSON object'] };
  // The old way, with the key itself in the file, is refused outright.
  if ('key' in raw) return { reasons: [`the file contains a "key": ${NEVER_THE_KEY}`] };
  const { body, nonce, sig } = raw;
  if (typeof body !== 'string' || typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce) || typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) {
    return { reasons: ['the file must hold "body", "nonce" and "sig", exactly as send-request.ps1 writes them (see CLAUDE.md)'] };
  }
  const reasons: string[] = [];
  const root = opts.projectRoot;

  // Who sent it? Only a signature made with the Proctor's key is accepted,
  // and only once.
  const owner = whoSigned(opts.paneKeys(), nonce, body, sig);
  if (owner === 'subagent') reasons.push('sub-agents cannot make requests themselves');
  else if (owner === 'terminal') reasons.push('only the Proctor can make requests; this key belongs to a plain terminal pane');
  else if (owner !== 'proctor') reasons.push('the signature does not match the Proctor\'s key: only the Proctor can make requests, by sending them with send-request.ps1');
  if (owner === 'proctor') {
    if (usedNonces.has(nonce)) reasons.push('this exact request was already sent once: write and send a new one');
    usedNonces.add(nonce);
  }

  // The request itself, inside "body".
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { reasons: [...reasons, 'the request in "body" is not valid JSON'] };
  }
  if (!isObject(parsed)) return { reasons: [...reasons, 'the request in "body" is not a JSON object'] };
  const r = parsed;
  const shownName = typeof r.name === 'string' ? r.name : undefined;
  if ('key' in r) reasons.push(`the request contains a "key": ${NEVER_THE_KEY}`);

  // The fields and their types.
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) reasons.push(`"name" must be text, 1 to ${MAX_NAME_LENGTH} characters`);
  else if (CONTROL_CHARS.test(name)) reasons.push('"name" must not contain control characters');
  const task = typeof r.task === 'string' ? r.task.trim() : '';
  if (!task) reasons.push('"task" must be text and not empty');
  else if (task.length > MAX_TASK_LENGTH) reasons.push(`"task" is longer than ${MAX_TASK_LENGTH} characters`);
  else if (task.startsWith('-')) reasons.push('"task" must not start with "-" (claude would read it as an option)');
  else if (CONTROL_CHARS_EXCEPT_LINES.test(task)) reasons.push('"task" must not contain control characters (other than new lines and tabs)');
  if (typeof r.readOnly !== 'boolean') reasons.push('"readOnly" must be true or false');
  const readOnly = r.readOnly === true;

  // An optional model: a plain name such as "opus" or "claude-opus-5-5".
  let model: string | null = null;
  if (r.model !== undefined && r.model !== null) {
    if (typeof r.model === 'string' && MODEL_NAME.test(r.model)) model = r.model;
    else reasons.push('"model" must be a model name such as "opus" or "claude-sonnet-5-5" (letters, digits, - . _ [ ])');
  }

  // The folder it works in: an existing folder inside the project.
  let folder: string | null = null;
  if (typeof r.folder !== 'string') {
    reasons.push('"folder" must be text');
  } else {
    folder = resolveInside(root, r.folder);
    if (!folder) reasons.push(`"folder" ${JSON.stringify(r.folder)} is not inside the project`);
    else if (!isFolder(folder)) {
      reasons.push(`"folder" ${JSON.stringify(r.folder)} is not an existing folder`);
      folder = null;
    }
  }

  // The paths it will edit: inside the project, not the app's own folder,
  // and consistent with readOnly.
  const owns: string[] = [];
  if (!Array.isArray(r.owns) || !r.owns.every((p) => typeof p === 'string' && p.trim() !== '')) {
    reasons.push('"owns" must be a list of paths');
  } else {
    const appFolder = path.join(root, '.agent-terminal');
    for (const p of r.owns as string[]) {
      const abs = resolveInside(root, p);
      if (!abs) reasons.push(`"owns" path ${JSON.stringify(p)} is not inside the project`);
      else if (isInsideOrSame(appFolder, abs)) reasons.push(`"owns" path ${JSON.stringify(p)} is inside .agent-terminal, which belongs to the app`);
      else owns.push(abs);
    }
    if (readOnly && r.owns.length > 0) reasons.push('a readOnly sub-agent edits nothing, so "owns" must be empty');
    if (!readOnly && r.owns.length === 0) reasons.push('"owns" is empty: list the paths it will edit, or set "readOnly" to true');
  }

  // The sub-agents already running: no shared paths, at most two, and room on screen.
  const running = opts.runningAgents();
  for (const mine of owns) {
    for (const agent of running) {
      for (const theirs of agent.owns) {
        if (isInsideOrSame(mine, theirs) || isInsideOrSame(theirs, mine)) {
          reasons.push(`"owns" path ${show(root, mine)} overlaps ${show(root, theirs)}, owned by running sub-agent "${agent.name}"`);
        }
      }
    }
  }
  if (running.length >= MAX_AGENTS) reasons.push(`${running.length} sub-agents are already running (at most ${MAX_AGENTS}); wait for one to end`);
  else if (!opts.hasRoomForPane()) reasons.push('there is no room for another pane (6 small panes are open); ask matt to close one');
  if (!opts.claudePath) reasons.push('claude.exe was not found on PATH');

  if (reasons.length > 0 || !folder) return { reasons, name: shownName };
  return { request: { file, name, task, folder, owns, readOnly, model }, reasons, name: shownName };
}

// Turns a path from a request into an absolute path and returns it only if it
// is inside the project. Links (junctions, symlinks) in the part that already
// exists are followed first, so a link can't lead outside.
function resolveInside(root: string, p: string): string | null {
  if (p.includes('\0')) return null;
  if (/^[\\/]{2}/.test(p)) return null; // \\server\share network paths: never touched
  let existing = path.resolve(root, p);
  const missing: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return null;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  let real: string;
  try {
    real = fs.realpathSync.native(existing);
  } catch {
    return null;
  }
  const full = path.join(real, ...missing);
  return isInsideOrSame(root, full) ? full : null;
}

function isInsideOrSame(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isFolder(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// A path as you'd write it in a request: relative to the project, with "/".
function show(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/') || '.';
}

async function askToApprove(win: BrowserWindow | null, request: AgentRequest, root: string): Promise<boolean> {
  if (!win) return false; // the window is closing
  const edits = request.readOnly
    ? 'Read-only: it can only read and search files in its folder. No editing, no shell commands, no MCP tools, no web.'
    : 'Will edit:\n' + request.owns.map((p) => `  • ${show(root, p)}`).join('\n');
  const options: MessageBoxOptions = {
    type: 'question',
    title: 'Sub-agent request',
    message: `The Proctor wants to start a sub-agent: ${request.name}`,
    detail:
      `Task:\n${request.task}\n\n` +
      `Works in: ${show(root, request.folder)}\n` +
      (request.model ? `Model: ${request.model}\n` : '') +
      `${edits}\n\n` +
      'It opens in a new pane running Claude Code in normal permission mode, so it asks you before each edit or command.',
    buttons: ['Approve', 'Deny'],
    defaultId: 1, // Enter means Deny, so nothing is approved by accident
    cancelId: 1,
    noLink: true,
  };
  const { response } = await dialog.showMessageBox(win, options);
  return response === 0;
}

// Writes the outcome next to the request's name in .agent-terminal/results/.
// Statuses: rejected (with reasons), denied, approved, ended.
export function writeResult(root: string, requestFile: string, result: Record<string, unknown>): void {
  try {
    const target = path.join(root, '.agent-terminal', 'results', path.basename(requestFile));
    const body = { request: requestFile, ...result, time: new Date().toISOString() };
    fs.writeFileSync(target + '.tmp', JSON.stringify(body, null, 2) + '\n');
    fs.renameSync(target + '.tmp', target); // swap in whole, so it's never read half-written
  } catch (err) {
    console.error('could not write result for', requestFile, err);
  }
}
