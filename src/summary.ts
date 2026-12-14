// summary.ts: what a sub-agent changed, and the short summary mtos writes
// for the Proctor when a sub-agent ends.
//
// "What changed" is git's view of the sub-agent's own paths (its "owns"):
// which files there differ from the last commit, as `git status` and
// `git diff --stat` show it. mtos looks once when the sub-agent starts and
// once when it ends. If its paths already had uncommitted changes at the
// start, the summary says so, because those weren't the sub-agent's doing.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { runGit } from './git';

export interface ChangedFile {
  path: string; // relative to the project, with "/"
  change: 'new' | 'changed' | 'deleted' | 'renamed';
}

export interface Changes {
  files: ChangedFile[];
  stat: string; // git diff --stat against the last commit (files git already tracks)
  error?: string; // why git couldn't tell
}

const NONE: Changes = { files: [], stat: '' };

// Each path as a git "pathspec" relative to the project. ":(literal)" makes
// git take it as a plain name, never a pattern.
function pathspecs(root: string, owns: string[]): string[] {
  return owns.map((p) => `:(literal)${path.relative(root, p).split(path.sep).join('/') || '.'}`);
}

export async function changesIn(git: string | null, root: string, owns: string[]): Promise<Changes> {
  if (owns.length === 0) return NONE; // read-only: it can't have changed anything
  if (!git) return { ...NONE, error: 'git.exe was not found on PATH' };
  const specs = pathspecs(root, owns);
  const status = await runGit(git, root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...specs]);
  if (status.code !== 0) return { ...NONE, error: firstLine(status.stderr) || `git status failed (${status.code})` };
  // git status gives paths from the top of the repository. If the project is
  // a folder inside a bigger repository, they start with that folder's path
  // (its "prefix"): take it off, so they read from the project, like "owns".
  const prefix = (await runGit(git, root, ['rev-parse', '--show-prefix'])).stdout.trim();
  const fromProject = (p: string) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p);

  // Entries are "XY path", separated by NUL; a rename is followed by its old name.
  const files: ChangedFile[] = [];
  const parts = status.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (xy.includes('R')) i++; // skip the old name
    const change: ChangedFile['change'] =
      xy === '??' || xy.includes('A') ? 'new' : xy.includes('D') ? 'deleted' : xy.includes('R') ? 'renamed' : 'changed';
    files.push({ path: fromProject(file), change });
  }

  let stat = '';
  const head = await runGit(git, root, ['rev-parse', '-q', '--verify', 'HEAD']);
  if (head.code === 0) {
    // --relative: paths from the project too, as above.
    const diff = await runGit(git, root, ['diff', '--no-ext-diff', '--no-textconv', '--relative', '--stat=100,70', 'HEAD', '--', ...specs]);
    stat = diff.code === 0 ? diff.stdout.replace(/\s+$/, '') : '';
  }
  return { files, stat };
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? '';
}

// The last lines of a pane's output, as plain text: colours, cursor moves and
// other terminal codes removed. A line a progress bar rewrote in place keeps
// only its last version.
export function plainTail(output: string, maxLines = 20): string {
  const text = output
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // window titles and other OSC codes
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // colours and cursor moves (CSI codes)
    .replace(/\x1b[@-Z\\-_]/g, '') // any other escape
    .replace(/\r\n/g, '\n');
  const lines = text
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd())
    .filter((line) => line.trim() !== '');
  return lines.slice(-maxLines).join('\n');
}

export interface AgentSummary {
  name: string;
  status: 'passed' | 'failed' | 'stopped';
  why: string; // in plain words: why that status
  exitCode: number | null; // Claude Code's
  check: { command: string; result: string; exitCode: number | null; output: string } | null;
  readOnly: boolean;
  owns: string[]; // as shown, relative to the project
  before: Changes | null; // its paths when it started
  after: Changes;
  started: string | null;
  ended: string;
  said?: string | null; // its last message when it said its task is done
  claudeOpen?: boolean; // ...and its Claude Code is still open
}

// Writes .agent-terminal/results/<request>.summary.md and returns its path
// relative to the project.
export function writeSummary(root: string, requestFile: string, s: AgentSummary): string {
  const base = path.basename(requestFile).replace(/\.json$/i, '');
  const relative = `.agent-terminal/results/${base}.summary.md`;
  const fence = (text: string) => '```text\n' + text.replace(/```/g, "'''") + '\n```';
  const lines: string[] = [];
  lines.push(`# Sub-agent "${s.name}": ${s.status}`, '');
  lines.push(`- Status: **${s.status}**: ${s.why}.`);
  lines.push(`- Claude Code: ${s.claudeOpen ? 'still open in its pane: matt can keep talking to it' : s.exitCode === null ? 'did not exit by itself' : `exited with code ${s.exitCode}`}.`);
  if (s.check) {
    lines.push(`- Check: \`${s.check.command}\`: ${s.check.result}${s.check.exitCode !== null ? ` (exit code ${s.check.exitCode})` : ''}.`);
  } else {
    lines.push('- Check: none was given.');
  }
  lines.push(`- Started: ${s.started ?? 'never'}. Ended: ${s.ended}.`, '');

  lines.push('## What changed in its paths', '');
  if (s.readOnly) {
    lines.push('Nothing: it was read-only.');
  } else {
    lines.push(`Its paths: ${s.owns.map((p) => `\`${p}\``).join(', ')}.`, '');
    if (s.after.error) {
      lines.push(`git could not tell: ${s.after.error}.`);
    } else if (s.after.files.length === 0) {
      lines.push('No changes: they match the last commit.');
    } else {
      for (const f of s.after.files) lines.push(`- ${f.change}: \`${f.path}\``);
      if (s.after.stat) lines.push('', 'git diff --stat (files git already tracked):', '', fence(s.after.stat));
    }
    if (s.before && s.before.files.length > 0) {
      lines.push('', 'Already changed before it started (not necessarily its work):', '');
      for (const f of s.before.files) lines.push(`- ${f.change}: \`${f.path}\``);
    }
  }
  if (s.check && s.check.output) {
    lines.push('', '## The check\'s last output', '', fence(s.check.output));
  }
  if (s.said) {
    lines.push('', '## In its own words', '', 'Its last message, when it said its task was done (its claim: check the changes above):', '', fence(s.said));
  }
  lines.push('');
  try {
    const target = path.join(root, relative);
    fs.writeFileSync(target + '.tmp', lines.join('\n'));
    fs.renameSync(target + '.tmp', target);
  } catch (err) {
    console.error('could not write summary for', requestFile, err);
  }
  return relative;
}
