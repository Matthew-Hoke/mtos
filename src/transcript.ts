// transcript.ts: tells mtos when a sub-agent has finished its task, while its
// Claude Code stays open, so matt can still talk to it.
//
// Every sub-agent is asked (DONE_PROMPT, given to claude with
// --append-system-prompt) to end its last message with DONE_LINE once its task
// is finished. Claude Code writes each session to a transcript, one JSON
// object a line:
//   <CLAUDE_CONFIG_DIR, or ~/.claude>/projects/<its folder, with every
//   character that isn't a letter or digit made "-">/<session ID>.jsonl
// mtos chose the session ID (sessions.ts), so it knows which file to read. It
// reads only lines added after the sub-agent started, and only the assistant's
// own: a turn is done when an assistant line that ended the turn
// (stop_reason "end_turn") has text whose last line is DONE_LINE.
//
// Nothing here can run anything: the worst a forged line can do is make mtos
// run the request's own check (the one matt approved) a little early.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DONE_LINE = '[mtos: done]';

// No double quotes in it: it travels on claude's command line.
export const DONE_PROMPT =
  'You are a sub-agent in mtos, working on one task for matt. When your task is finished, or you cannot go further ' +
  'without matt, end your last message with a short summary of what you did and what is left, then this line on its own: ' +
  `${DONE_LINE} . Write that line only then, as the very last line. mtos then runs the task's check and tells the Proctor. ` +
  'matt can still talk to you here afterwards: every reply of yours that finishes what he asked ends with the line again, ' +
  'even a short answer or one he wants in a set form.';

const MAX_TEXT = 8000; // of the agent's own summary, kept for the results

// Where Claude Code keeps its transcripts.
export function projectsFolder(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

// Where Claude Code writes the transcript of a session started in `cwd`.
// (Over 200 characters, Claude Code shortens the folder name and adds a hash:
// then the watcher finds the file by looking in every folder.)
export function transcriptPath(projects: string, cwd: string, sessionId: string): string {
  return path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
}

// Text whose last line is DONE_LINE.
export function endsDone(text: string): boolean {
  const lines = text.trimEnd().split(/\r?\n/);
  return lines[lines.length - 1].trim() === DONE_LINE;
}

// The text without its DONE_LINE: the agent's own summary.
export function withoutDone(text: string): string {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines[lines.length - 1].trim() === DONE_LINE) lines.pop();
  const out = lines.join('\n').trim();
  return out.length > MAX_TEXT ? out.slice(0, MAX_TEXT) + ' …' : out;
}

export interface DoneTurn {
  text: string; // its last message, without DONE_LINE
  messageId: string;
  at: string; // the line's timestamp
}

// Reads transcript lines, in order, and says which end a done turn. Lines
// timestamped before `since` (an earlier run of a reopened session) are skipped.
export class DoneReader {
  private seen = new Set<string>();
  private rest: Buffer = Buffer.alloc(0);
  constructor(private since: number) {}

  // Takes raw bytes as they arrive; a line split across reads waits for its end.
  feed(bytes: Buffer): DoneTurn[] {
    const all = this.rest.length ? Buffer.concat([this.rest, bytes]) : bytes;
    const out: DoneTurn[] = [];
    let start = 0;
    for (let nl = all.indexOf(10, start); nl >= 0; nl = all.indexOf(10, start)) {
      const turn = this.line(all.subarray(start, nl).toString('utf8'));
      if (turn) out.push(turn);
      start = nl + 1;
    }
    this.rest = Buffer.from(all.subarray(start));
    return out;
  }

  private line(raw: string): DoneTurn | null {
    if (!raw.trim()) return null;
    let o: unknown;
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!o || typeof o !== 'object') return null;
    const entry = o as { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: unknown };
    if (entry.type !== 'assistant' || entry.isSidechain === true) return null;
    const at = typeof entry.timestamp === 'string' ? entry.timestamp : '';
    const time = Date.parse(at);
    if (!Number.isFinite(time) || time < this.since) return null;
    const m = entry.message as { id?: unknown; stop_reason?: unknown; content?: unknown } | undefined;
    if (!m || m.stop_reason !== 'end_turn' || !Array.isArray(m.content)) return null;
    const text = m.content
      .filter((p): p is { type: 'text'; text: string } => !!p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
    if (!text || !endsDone(text)) return null;
    const messageId = typeof m.id === 'string' ? m.id : `${at}:${text.length}`;
    if (this.seen.has(messageId)) return null;
    this.seen.add(messageId);
    return { text: withoutDone(text), messageId, at };
  }
}

// Watches a session's transcript and calls onDone for each done turn. Returns
// the function that stops watching. It reads what is added (polling, which
// works the same on every drive), from the size the file had when watching
// began, or from the start if it didn't exist yet.
export function watchTranscript(
  where: { projects: string; cwd: string; sessionId: string; since: number },
  onDone: (turn: DoneTurn) => void,
  everyMs = 700,
): () => void {
  const reader = new DoneReader(where.since - 1000); // a second's leeway for the clocks
  const direct = transcriptPath(where.projects, where.cwd, where.sessionId);
  let file: string | null = null;
  let offset = 0;
  let polls = 0;
  let stopped = false;

  const find = (): string | null => {
    if (fs.existsSync(direct)) return direct;
    if (polls % 5 !== 0) return null; // the slow search, now and then
    try {
      for (const d of fs.readdirSync(where.projects, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const f = path.join(where.projects, d.name, `${where.sessionId}.jsonl`);
        if (fs.existsSync(f)) return f;
      }
    } catch {
      // No projects folder yet.
    }
    return null;
  };

  const sizeOf = (f: string): number | null => {
    try {
      return fs.statSync(f).size;
    } catch {
      return null;
    }
  };

  // A file there already is an earlier run of this session: start at its end.
  const before = sizeOf(direct);
  if (before !== null) {
    file = direct;
    offset = before;
  }

  const poll = () => {
    if (stopped) return;
    polls++;
    if (!file) {
      file = find();
      if (!file) return;
      offset = 0; // found later: read it all (the timestamps skip earlier runs)
    }
    const size = sizeOf(file);
    if (size === null) return;
    if (size < offset) offset = 0; // rewritten
    if (size === offset) return;
    let fd: number | null = null;
    try {
      fd = fs.openSync(file, 'r');
      const want = Math.min(size - offset, 8 * 1024 * 1024);
      const buf = Buffer.alloc(want);
      const got = fs.readSync(fd, buf, 0, want, offset);
      offset += got;
      for (const turn of reader.feed(buf.subarray(0, got))) {
        if (!stopped) onDone(turn);
      }
    } catch {
      // Being written or moved: try again next time.
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  };

  const timer = setInterval(poll, everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
