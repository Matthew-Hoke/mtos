// sessions.ts: mtos's own record of each sub-agent's Claude Code session, so
// one can be reopened where it left off (claude --resume <session ID>).
//
// The record lives in mtos's user data folder, never in the project: a
// sub-agent can edit files in the project (results included), so a session ID
// read from there could point a reopened pane at some other conversation, such
// as one of your own. Only main.ts writes this file. No Electron here, so the
// tests can load it with plain Node.
//
// Storage is tiny: about 300 bytes a sub-agent, the newest 200 kept. The
// conversations themselves are the transcripts Claude Code writes anyway.

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SessionRecord {
  project: string; // the project's top folder (absolute)
  request: string; // the request's file name, e.g. "alarm-engine-1.json"
  name: string; // its pane title
  sessionId: string; // the Claude Code session ID it was started with
  folder: string; // where it works (absolute)
  owns: string[]; // absolute paths
  readOnly: boolean;
  model: string | null;
  check: string | null;
  started: string; // ISO time of its latest start
}

const KEEP = 200;
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// A request's file name, with or without ".json".
export const requestFile = (name: string) => (/\.json$/i.test(name) ? name : `${name}.json`).toLowerCase();

function valid(r: unknown): r is SessionRecord {
  const x = r as SessionRecord;
  return !!x && typeof x.project === 'string' && typeof x.request === 'string' && typeof x.name === 'string' &&
    typeof x.sessionId === 'string' && SESSION_ID.test(x.sessionId) && typeof x.folder === 'string' &&
    Array.isArray(x.owns) && x.owns.every((p) => typeof p === 'string') && typeof x.readOnly === 'boolean';
}

export function loadSessions(file: string): SessionRecord[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch {
    return [];
  }
}

// Adds or refreshes a record (newest first). A record for the same project and
// request is replaced.
export function rememberSession(file: string, rec: SessionRecord): void {
  const rest = loadSessions(file).filter((r) => !(samePath(r.project, rec.project) && r.request.toLowerCase() === rec.request.toLowerCase()));
  const list = [rec, ...rest].slice(0, KEEP);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(list, null, 2) + '\n');
    fs.renameSync(file + '.tmp', file);
  } catch (err) {
    console.error('could not save the sub-agent sessions', err);
  }
}

// The record of an earlier request in this project, by its file name (with or
// without ".json"), or undefined.
export function findSession(file: string, project: string, request: string): SessionRecord | undefined {
  const want = requestFile(request);
  return loadSessions(file).find((r) => samePath(r.project, project) && r.request.toLowerCase() === want);
}
