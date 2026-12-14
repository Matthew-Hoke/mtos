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
//   4. otherwise ask you in the approval window (approval.ts), look at the
//      folder once more, and only then open the sub-agent's pane. (main.ts
//      then starts it, or queues it if two are already running.)

import { createHmac, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import { askInWindow, tellNotStarted } from './approval';
import { editRules } from './permissions';
import type { SessionRecord } from './sessions';

// A request that passed every check.
export interface AgentRequest {
  file: string; // the request's file name, e.g. "fix-tests.json"
  name: string;
  task: string;
  folder: string; // absolute real path (no links in it), inside the project
  folderId: string; // which folder on disk it was when checked (volume and file number)
  owns: string[]; // absolute paths, inside the project
  readOnly: boolean;
  model: string | null; // a model name for claude's --model, or null for its default
  check: string | null; // a command that must succeed for it to pass, such as "npm test"
  resume: string | null; // a reopen: the Claude Code session it continues (from mtos's own record)
  resumes: string | null; // ...and the earlier request it reopens, as the Proctor named it
}

// Who a key belongs to. Every pane's process gets its own secret key.
export type KeyOwner = 'proctor' | 'terminal' | 'subagent' | undefined;

export interface GatekeeperOptions {
  projectRoot: string; // absolute, with links already resolved
  claudePath: string | null; // claude.exe, or null if it wasn't found
  getWindow(): BrowserWindow | null;
  paneKeys(): { key: string; role: Exclude<KeyOwner, undefined> }[]; // every open pane's key
  // (The keys never leave main.ts and the panes' own processes.)
  runningAgents(): AgentRequest[]; // queued and running, and approved ones whose pane is still opening
  hasRoomForPane(): boolean;
  openAgent(request: AgentRequest): void;
  findSession(request: string): SessionRecord | undefined; // mtos's record of an earlier sub-agent in this project
  sessionOpen(sessionId: string): boolean; // that session is still open in a pane
}

const MAX_NAME_LENGTH = 40;
const MAX_TASK_LENGTH = 2000;
const MAX_CHECK_LENGTH = 500;
// Control characters could hide terminal escape codes in a pane's title or output.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL_CHARS_EXCEPT_LINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
// Characters you can't see, or that change how the text around them is shown,
// so the dialog could show something other than what the sub-agent gets:
//  - format characters (Unicode's "Cf"): direction controls such as U+202E,
//    which make text read in a different order, zero-width spaces and joiners,
//    the byte-order mark, soft hyphens, invisible "tag" letters;
//  - unassigned, private-use and broken (lone surrogate) characters;
//  - line and paragraph separators, and every space other than the normal
//    one (a no-break space looks exactly like a space);
//  - invisible fillers and joiners that Unicode files elsewhere: the combining
//    grapheme joiner, Hangul and Khmer fillers, Mongolian selectors, the blank
//    Braille cell, and variation selectors.
// Tabs and line breaks stay allowed (the control-character checks handle them).
const INVISIBLE =
  /[\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]/u;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._\[\]-]{0,63}$/;

// Starts watching the project's requests folder. Returns a function that stops
// watching (when another project is opened, or in Terminal mode). A request
// already being looked at still gets its answer.
export function startGatekeeper(opts: GatekeeperOptions): () => void {
  const requestsDir = path.join(opts.projectRoot, '.agent-terminal', 'requests');
  fs.mkdirSync(requestsDir, { recursive: true });
  fs.mkdirSync(path.join(opts.projectRoot, '.agent-terminal', 'results'), { recursive: true });
  fs.mkdirSync(path.join(opts.projectRoot, '.agent-terminal', 'drafts'), { recursive: true }); // where the Proctor writes drafts

  // Every signed request's nonce, so a copy of one can never be used again.
  const usedNonces = new Set<string>();

  // One request at a time: while a dialog is open, new files wait their turn.
  let busy = false;
  let stopped = false;
  const timer = setInterval(async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      for (const file of listRequests(requestsDir)) {
        if (stopped) break;
        await handleRequest(opts, requestsDir, file, usedNonces);
      }
    } finally {
      busy = false;
    }
  }, 1000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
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
  // The dialog may have been open a long time: look at the folder again.
  const changed = folderStillTheSame(opts.projectRoot, request);
  if (changed) {
    writeResult(opts.projectRoot, file, { status: 'rejected', name, reasons: [`not started: ${changed}`] });
    tellNotStarted(opts.getWindow(), request.name, changed);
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
  let r = parsed;
  const shownName = typeof r.name === 'string' ? r.name : undefined;
  if ('key' in r) reasons.push(`the request contains a "key": ${NEVER_THE_KEY}`);

  // A reopen: "resume" names an earlier request in this project. Its folder,
  // paths, read-only setting, model and check come from mtos's own record of
  // that sub-agent (sessions.ts), never from this request or the project's
  // files, and every check below runs on them again.
  let earlier: SessionRecord | undefined;
  if (r.resume !== undefined && r.resume !== null) {
    if (typeof r.resume !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(r.resume)) {
      reasons.push('"resume" must be the name of an earlier request in this project, such as "fix-tests-1"');
    } else {
      earlier = opts.findSession(r.resume);
      if (!earlier) reasons.push(`"resume": mtos has no record of a sub-agent from a request named "${r.resume}" in this project`);
      else if (opts.sessionOpen(earlier.sessionId)) reasons.push(`"resume": "${r.resume}" is still open in its pane; matt can use it there, or close its pane first`);
    }
    for (const field of ['folder', 'owns', 'readOnly', 'model', 'check']) {
      if (field in r) reasons.push(`with "resume", leave out "${field}": it comes from the earlier sub-agent`);
    }
    if (earlier) r = { ...r, folder: earlier.folder, owns: earlier.owns, readOnly: earlier.readOnly, model: earlier.model, check: earlier.check };
  }

  // The fields and their types.
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) reasons.push(`"name" must be text, 1 to ${MAX_NAME_LENGTH} characters`);
  else if (CONTROL_CHARS.test(name)) reasons.push('"name" must not contain control characters');
  else if (invisibleIn(name)) reasons.push(invisibleReason('"name"', invisibleIn(name)!));
  const task = typeof r.task === 'string' ? r.task.trim() : '';
  if (!task) reasons.push('"task" must be text and not empty');
  else if (task.length > MAX_TASK_LENGTH) reasons.push(`"task" is longer than ${MAX_TASK_LENGTH} characters`);
  else if (task.startsWith('-')) reasons.push('"task" must not start with "-" (claude would read it as an option)');
  else if (CONTROL_CHARS_EXCEPT_LINES.test(task)) reasons.push('"task" must not contain control characters (other than new lines and tabs)');
  else if (invisibleIn(task)) reasons.push(invisibleReason('"task"', invisibleIn(task)!));
  if (typeof r.readOnly !== 'boolean') reasons.push('"readOnly" must be true or false');
  const readOnly = r.readOnly === true;

  // An optional model: a plain name such as "opus" or "claude-opus-5-5".
  let model: string | null = null;
  if (r.model !== undefined && r.model !== null) {
    if (typeof r.model === 'string' && MODEL_NAME.test(r.model)) model = r.model;
    else reasons.push('"model" must be a model name such as "opus" or "claude-sonnet-5-5" (letters, digits, - . _ [ ])');
  }

  // An optional check: one line of plain text that cmd.exe runs from the
  // project's top folder after claude exits. Only for sub-agents that edit.
  let check: string | null = null;
  if (r.check !== undefined && r.check !== null) {
    const c = typeof r.check === 'string' ? r.check.trim() : '';
    if (!c) reasons.push('"check" must be a command, such as "npm test", or left out');
    else if (c.length > MAX_CHECK_LENGTH) reasons.push(`"check" is longer than ${MAX_CHECK_LENGTH} characters`);
    else if (CONTROL_CHARS.test(c)) reasons.push('"check" must be one line, with no control characters');
    else if (invisibleIn(c)) reasons.push(invisibleReason('"check"', invisibleIn(c)!));
    else if (readOnly) reasons.push('a readOnly sub-agent cannot have a "check": a check is a command, and read-only sub-agents run no commands');
    else check = c;
  }

  // The folder it works in: an existing folder inside the project.
  let folder: string | null = null;
  let folderId: string | null = null;
  if (typeof r.folder !== 'string') {
    reasons.push('"folder" must be text');
  } else if (invisibleIn(r.folder)) {
    reasons.push(invisibleReason(`"folder" ${JSON.stringify(r.folder)}`, invisibleIn(r.folder)!));
  } else {
    folder = resolveInside(root, r.folder);
    folderId = folder ? folderIdentity(folder) : null;
    if (!folder) reasons.push(`"folder" ${JSON.stringify(r.folder)} is not inside the project`);
    else if (!folderId) {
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
      if (invisibleIn(p)) {
        reasons.push(invisibleReason(`"owns" path ${JSON.stringify(p)}`, invisibleIn(p)!));
        continue;
      }
      const abs = resolveInside(root, p);
      if (!abs) reasons.push(`"owns" path ${JSON.stringify(p)} is not inside the project`);
      else if (isInsideOrSame(appFolder, abs)) reasons.push(`"owns" path ${JSON.stringify(p)} is inside .agent-terminal, which belongs to the app`);
      else owns.push(abs);
    }
    if (readOnly && r.owns.length > 0) reasons.push('a readOnly sub-agent edits nothing, so "owns" must be empty');
    if (!readOnly && r.owns.length === 0) reasons.push('"owns" is empty: list the paths it will edit, or set "readOnly" to true');
  }

  // The sub-agents already queued or running: no shared paths, and room on
  // screen. (A third one isn't refused: it waits in the queue.)
  reasons.push(...ownsOverlap(root, owns, opts.runningAgents()).map((o) => `"owns" path ${o}, which is queued, running or still open`));
  if (!opts.hasRoomForPane()) reasons.push('there is no room for another pane (6 small panes are open); ask matt to close one');
  if (!opts.claudePath) reasons.push('claude.exe was not found on PATH');

  if (reasons.length > 0 || !folder || !folderId) return { reasons, name: shownName };
  const resume = earlier ? earlier.sessionId : null;
  const resumes = earlier ? earlier.request.replace(/\.json$/i, '') : null;
  return { request: { file, name, task, folder, folderId, owns, readOnly, model, check, resume, resumes }, reasons, name: shownName };
}

// Where a sub-agent's paths overlap those of others (a folder overlaps
// everything inside it), as "<mine> overlaps <theirs>, owned by sub-agent "<name>"".
export function ownsOverlap(root: string, owns: string[], others: AgentRequest[]): string[] {
  const out: string[] = [];
  for (const mine of owns) {
    for (const agent of others) {
      for (const theirs of agent.owns) {
        if (isInsideOrSame(mine, theirs) || isInsideOrSame(theirs, mine)) {
          out.push(`${show(root, mine)} overlaps ${show(root, theirs)}, owned by sub-agent "${agent.name}"`);
        }
      }
    }
  }
  return out;
}

// The first invisible or direction-changing character in a text, as
// "U+202E at character 13", or null if there is none.
function invisibleIn(text: string): string | null {
  const match = INVISIBLE.exec(text);
  if (!match) return null;
  const code = match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
  return `U+${code} at character ${[...text.slice(0, match.index)].length + 1}`;
}

function invisibleReason(field: string, where: string): string {
  return `${field} contains an invisible or direction-changing character (${where}), so the dialog could show something other than what the sub-agent gets: use plain visible characters`;
}

// Which folder on disk a path is right now: its volume and file number. A
// folder that is deleted and made again under the same name gets a new one.
// null if it isn't an existing folder.
function folderIdentity(p: string): string | null {
  try {
    const stat = fs.statSync(p, { bigint: true }); // file numbers are too big for a normal number
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

// Looks at a sub-agent's folder again: right after you approve, and once more
// right before it starts. Since the checks, the dialog may have been open for
// minutes, and in that time the folder could have been swapped for a link (a
// junction) to somewhere else. It must still be the very same folder: links
// resolved, the same real path, inside the project, and the same folder on
// disk. Returns what changed, or null if nothing did.
export function folderStillTheSame(root: string, request: AgentRequest): string | null {
  const shown = show(root, request.folder);
  let real: string;
  try {
    real = fs.realpathSync.native(request.folder); // follows every link to where it really leads
  } catch {
    return `its folder "${shown}" no longer exists`;
  }
  if (!isInsideOrSame(root, real)) return `its folder "${shown}" now leads outside the project, to ${real}`;
  if (path.relative(request.folder, real) !== '') return `its folder "${shown}" changed: it now leads to "${show(root, real)}"`;
  const id = folderIdentity(real);
  if (!id) return `its folder "${shown}" is no longer a folder`;
  if (id !== request.folderId) return `its folder "${shown}" was replaced by a different folder`;
  return null;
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

// A path as you'd write it in a request: relative to the project, with "/".
function show(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/') || '.';
}

async function askToApprove(win: BrowserWindow | null, request: AgentRequest, root: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return false; // the window is closing
  return askInWindow(win, {
    name: request.name,
    worksIn: show(root, request.folder),
    readOnly: request.readOnly,
    edits: request.owns.map((p) => show(root, p)),
    editsAsk: request.readOnly ? [] : editRules(request.owns).skipped.map((p) => show(root, p)),
    resumes: request.resumes,
    model: request.model,
    check: request.check,
    task: request.task,
  });
}

// Writes the outcome next to the request's name in .agent-terminal/results/.
// Statuses: rejected (with reasons), denied, approved, queued, running, then
// passed, failed or stopped (written by main.ts, with the check and the
// changes). A request can go from approved to rejected if its folder changed
// before the sub-agent started.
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
