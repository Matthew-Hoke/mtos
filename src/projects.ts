// projects.ts: the project folder mtos works in, chosen when it starts.
//
// Every pane starts in the project, sub-agents can only work inside it, and
// mtos keeps its own working files in <project>\.agent-terminal. Opening a
// project:
//  1. checks the folder: it must exist, must not be on the network, and must
//     be a git repository that can see its files (mtos uses git to show what
//     each sub-agent changed). If it isn't one, you're offered `git init`;
//  2. makes sure the Proctor has its rules (src/proctor-rules.md) in the
//     project's CLAUDE.md: written as a new CLAUDE.md if the project has
//     none, but only added to an existing one if you say yes;
//  3. tells git to ignore .agent-terminal, in .git\info\exclude, which is
//     this computer's own list and never committed or shared;
//  4. remembers the folder among the recent projects.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { runGit } from './git';

// The rules sit between these two lines in a CLAUDE.md, so mtos can find
// them, see whether they're up to date, and replace only that part.
export const RULES_START = '<!-- mtos: Proctor rules start. mtos keeps this part up to date; write your own notes above or below it. -->';
export const RULES_END = '<!-- mtos: Proctor rules end -->';

// present:  the project's CLAUDE.md has the current rules.
// none:     the project has no CLAUDE.md: mtos writes one with the rules.
// missing:  it has its own CLAUDE.md without them: ask before adding them.
// outdated: it has an older copy: ask before updating it.
export type RulesState = 'present' | 'none' | 'missing' | 'outdated';

export type Problem = 'invalid' | 'network' | 'missing' | 'not-folder' | 'no-git' | 'not-git' | 'ignored' | 'git-error';

export interface ProjectCheck {
  ok: boolean;
  folder: string; // as given
  path?: string; // the real path (links followed)
  name?: string;
  problem?: Problem;
  message?: string; // the problem, in plain words
  canInit?: boolean; // `git init` here would fix it
  rules?: RulesState;
  rulesFile?: string; // the CLAUDE.md the rules are in or would go in, relative to the project
}

const fail = (folder: string, problem: Problem, message: string, extra: Partial<ProjectCheck> = {}): ProjectCheck => ({
  ok: false, folder, problem, message, ...extra,
});

export async function inspectProject(folder: unknown, git: string | null, rulesText: string): Promise<ProjectCheck> {
  if (typeof folder !== 'string' || !folder.trim() || folder.includes('\0')) return fail(String(folder), 'invalid', 'That is not a folder path.');
  if (/^[\\/]{2}/.test(folder)) return fail(folder, 'network', 'Network folders (\\\\server\\share) are not supported. Choose a folder on this computer.');
  const full = path.resolve(folder);
  let real: string;
  try {
    if (!fs.statSync(full).isDirectory()) return fail(folder, 'not-folder', 'That is a file, not a folder.');
    real = fs.realpathSync.native(full);
  } catch {
    return fail(folder, 'missing', 'That folder no longer exists.');
  }
  if (/^[\\/]{2}/.test(real)) return fail(folder, 'network', 'That folder leads to a network folder, which is not supported.');
  const name = path.basename(real) || real;
  if (!git) return fail(folder, 'no-git', 'git.exe was not found on PATH. mtos needs git to show what each sub-agent changed.', { path: real, name });

  // Is it inside a git repository?
  const top = await runGit(git, real, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) {
    if (/not a git repository/i.test(top.stderr)) {
      return fail(folder, 'not-git', 'This folder is not a git repository. mtos needs git to show what each sub-agent changed.', { path: real, name, canInit: true });
    }
    return fail(folder, 'git-error', `git could not read this folder: ${top.stderr.trim().split(/\r?\n/)[0] || `error ${top.code}`}`, { path: real, name });
  }
  // Inside one, but ignored by it (like mtos's own playground)? Then git
  // can't see changes here. A made-up file name tells: would git ignore it?
  const topPath = path.resolve(top.stdout.trim());
  const relative = path.relative(topPath, real);
  if (relative && !relative.startsWith('..')) {
    const probe = `${relative.split(path.sep).join('/')}/.mtos-probe`;
    const ignored = await runGit(git, topPath, ['check-ignore', '-q', '--', probe]);
    if (ignored.code === 0) {
      return fail(folder, 'ignored', `This folder is inside the git repository ${topPath}, but that repository ignores it, so git can't see changes made here.`, {
        path: real, name, canInit: true,
      });
    }
  }

  const { state, file } = rulesState(real, rulesText);
  return { ok: true, folder, path: real, name, rules: state, rulesFile: file };
}

// Runs `git init` in a folder that isn't a repository yet.
export async function initRepo(folder: string, git: string | null): Promise<string | null> {
  if (!git) return 'git.exe was not found on PATH';
  const result = await runGit(git, folder, ['init']);
  return result.code === 0 ? null : result.stderr.trim() || `git init failed (${result.code})`;
}

// ---- The Proctor's rules ----------------------------------------------------------

const normalize = (text: string) => text.replace(/\r\n/g, '\n').trim();

// The rules block in a text, from RULES_START to RULES_END, or null.
function findBlock(text: string): { start: number; end: number } | null {
  const start = text.indexOf(RULES_START);
  if (start < 0) return null;
  const endMark = text.indexOf(RULES_END, start);
  if (endMark < 0) return null;
  return { start, end: endMark + RULES_END.length };
}

function rulesState(root: string, rulesText: string): { state: RulesState; file?: string } {
  const candidates = ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')];
  const existing = candidates.filter((f) => fs.existsSync(path.join(root, f)));
  if (existing.length === 0) return { state: 'none', file: 'CLAUDE.md' };
  for (const f of existing) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const block = findBlock(text);
    if (block) return { state: normalize(text.slice(block.start, block.end)) === normalize(rulesText) ? 'present' : 'outdated', file: f };
  }
  return { state: 'missing', file: existing[0] };
}

// Puts the rules in place. A project with no CLAUDE.md gets one; an existing
// one is only changed when `consent` is true (you said yes). Returns what it did.
export function applyRules(root: string, check: ProjectCheck, rulesText: string, consent: boolean): 'created' | 'added' | 'updated' | 'skipped' | 'unchanged' {
  const file = path.join(root, check.rulesFile ?? 'CLAUDE.md');
  switch (check.rules) {
    case 'none':
      fs.writeFileSync(file, rulesText);
      return 'created';
    case 'missing': {
      if (!consent) return 'skipped';
      const text = fs.readFileSync(file, 'utf8');
      const newline = text.includes('\r\n') ? '\r\n' : '\n';
      const block = rulesText.replace(/\r?\n/g, newline);
      fs.writeFileSync(file, text.replace(/\s*$/, '') + newline + newline + block);
      return 'added';
    }
    case 'outdated': {
      if (!consent) return 'skipped';
      const text = fs.readFileSync(file, 'utf8');
      const block = findBlock(text);
      if (!block) return 'skipped';
      const newline = text.includes('\r\n') ? '\r\n' : '\n';
      const fresh = rulesText.replace(/\r?\n/g, newline).replace(/\s*$/, '');
      fs.writeFileSync(file, text.slice(0, block.start) + fresh + text.slice(block.end));
      return 'updated';
    }
    default:
      return 'unchanged';
  }
}

// Asks git to ignore .agent-terminal in this project, on this computer only:
// a line in the repository's info/exclude file, which is never committed.
export async function excludeAppFolder(root: string, git: string | null): Promise<void> {
  if (!git) return;
  const where = await runGit(git, root, ['rev-parse', '--git-path', 'info/exclude']);
  if (where.code !== 0) return;
  const file = path.resolve(root, where.stdout.trim());
  try {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (text.split(/\r?\n/).some((line) => line.trim() === '.agent-terminal/')) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lead = text && !text.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(file, `${text}${lead}# mtos's working files (requests, results, task files)\n.agent-terminal/\n`);
  } catch {
    // Not fatal: git status just lists .agent-terminal as new.
  }
}

// ---- Recent projects ------------------------------------------------------------

export interface RecentProject {
  path: string;
  name: string;
  opened: string; // when, as an ISO time
  exists: boolean;
}

const MAX_RECENT = 8;

export function loadRecents(file: string): RecentProject[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return [];
    return list
      .filter((r) => r && typeof r.path === 'string' && typeof r.name === 'string' && typeof r.opened === 'string')
      .slice(0, MAX_RECENT)
      .map((r) => ({ path: r.path, name: r.name, opened: r.opened, exists: fs.existsSync(r.path) }));
  } catch {
    return [];
  }
}

export function rememberProject(file: string, projectPath: string, name: string): void {
  const same = (a: string) => a.toLowerCase() === projectPath.toLowerCase();
  const list = [
    { path: projectPath, name, opened: new Date().toISOString() },
    ...loadRecents(file).filter((r) => !same(r.path)).map(({ path: p, name: n, opened }) => ({ path: p, name: n, opened })),
  ].slice(0, MAX_RECENT);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
  } catch {
    // Not remembered; nothing else depends on it.
  }
}
