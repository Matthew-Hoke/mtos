// github.ts: what the Projects page needs from GitHub and from git.
//
//  - Your GitHub repos, through the GitHub CLI (gh): the account it's signed in
//    to, and every repository that account can reach (its own, ones it
//    collaborates on, and its organisations').
//  - Cloning one of them.
//  - For the open project: its remotes, its branch, and how many commits
//    aren't pushed yet. That comes from git alone, from what it last heard
//    from each remote: mtos never fetches.
//  - Pushing a branch, and creating a new GitHub repository to push to.
//
// It never asks you anything itself: main.ts shows the confirm dialog before
// anything is pushed, created or changed. gh and git are run directly (no
// shell), and gh is told never to wait for an answer.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { findOnPath, runGit } from './git';

// The exact commands the page shows when gh is missing or not signed in.
export const INSTALL_GH = 'winget install --id GitHub.cli';
export const SIGN_IN_GH = 'gh auth login';

// At most this many repos are listed (the most recently pushed ones).
export const MAX_REPOS = 1000;

// gh.exe: on PATH, or where its installer puts it. (Right after you install it,
// Windows adds it to PATH only for programs started afterwards, so a running
// mtos looks there too.) Only gh.exe counts, never a gh.cmd or gh.bat.
export function findGh(): string | null {
  const onPath = findOnPath('gh.exe');
  if (onPath) return onPath;
  const local = process.env.LOCALAPPDATA;
  for (const base of [process.env.ProgramFiles, local ? path.join(local, 'Programs') : undefined]) {
    const candidate = base ? path.join(base, 'GitHub CLI', 'gh.exe') : null;
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export interface RunResult {
  code: number; // 0 means it worked; -1 means it couldn't start or took too long
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function runGh(gh: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      gh,
      args,
      {
        cwd: opts.cwd,
        windowsHide: true,
        timeout: opts.timeoutMs ?? 60000,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: '1', // never wait for an answer
          GH_NO_UPDATE_NOTIFIER: '1',
          GH_SPINNER_DISABLED: '1',
          NO_COLOR: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
        const code = !e ? 0 : typeof e.code === 'number' ? e.code : -1;
        resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut: !!e?.killed });
      },
    );
  });
}

const firstLine = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
// The last few lines of a command's messages, for an error (one line, or kept
// as lines when `join` is a line break).
export const lastLines = (text: string, n = 3, join = ' ') =>
  text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^=+$/.test(l)).slice(-n).join(join);

// ---- Your repos ----------------------------------------------------------------------

export interface GhRepo {
  fullName: string; // owner/name
  owner: string;
  name: string;
  visibility: 'private' | 'public' | 'internal';
  pushedAt: string | null; // the last push, as an ISO date
  description: string | null;
  fork: boolean;
  archived: boolean;
}

export type GhList =
  | { state: 'missing'; install: string; signIn: string }
  | { state: 'signed-out'; signIn: string; detail: string }
  | { state: 'error'; message: string }
  | { state: 'ok'; login: string; repos: GhRepo[]; truncated: boolean };

// GitHub's own rules: an account name is letters, digits and single hyphens
// (up to 39); a repository name is letters, digits, '.', '-' and '_'.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const FULL_NAME = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

export const isFullName = (s: unknown): s is string => typeof s === 'string' && FULL_NAME.test(s) && !/\/\.\.?$/.test(s);

// Each repo as one line of JSON, with only the fields mtos shows.
const REPO_FIELDS = '.[] | {full_name, private, visibility, pushed_at, description, fork, archived} | @json';

// Reads gh's answer: one JSON object per line. Anything that doesn't look
// right is skipped. Newest push first, each repo once.
export function parseRepoLines(stdout: string): GhRepo[] {
  const seen = new Set<string>();
  const repos: GhRepo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (!r || typeof r !== 'object' || !isFullName(r.full_name)) continue;
    const fullName = r.full_name as string;
    if (seen.has(fullName.toLowerCase())) continue;
    seen.add(fullName.toLowerCase());
    const [owner, name] = fullName.split('/');
    const v = typeof r.visibility === 'string' ? r.visibility.toLowerCase() : '';
    const visibility = v === 'public' || v === 'private' || v === 'internal' ? v : r.private === false ? 'public' : 'private';
    const pushedAt = typeof r.pushed_at === 'string' && !Number.isNaN(Date.parse(r.pushed_at)) ? r.pushed_at : null;
    repos.push({
      fullName,
      owner,
      name,
      visibility,
      pushedAt,
      description: typeof r.description === 'string' ? r.description.slice(0, 300) : null,
      fork: r.fork === true,
      archived: r.archived === true,
    });
  }
  return repos.sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
}

// gh's exit code 4 means "sign in first"; older versions only say so in words.
export function isSignedOut(r: RunResult): boolean {
  return r.code === 4 || /gh auth login|not logged in|authentication required|HTTP 401|Bad credentials/i.test(r.stderr);
}

function failure(r: RunResult): GhList {
  if (r.timedOut) return { state: 'error', message: 'GitHub CLI took too long to answer. Is the internet connected?' };
  if (isSignedOut(r)) return { state: 'signed-out', signIn: SIGN_IN_GH, detail: firstLine(r.stderr) };
  return { state: 'error', message: firstLine(r.stderr) || `gh failed (exit code ${r.code})` };
}

// The account gh is signed in to.
export async function ghLogin(gh: string): Promise<{ login: string } | { problem: GhList }> {
  const user = await runGh(gh, ['api', 'user', '--jq', '.login'], { timeoutMs: 30000 });
  if (user.code !== 0) return { problem: failure(user) };
  const login = user.stdout.trim();
  if (!LOGIN.test(login)) return { problem: { state: 'error', message: 'GitHub CLI gave an unexpected account name.' } };
  return { login };
}

// Every repo the signed-in account can reach. GitHub's /user/repos gives the
// account's own, the ones it collaborates on, and its organisations' repos.
export async function listRepos(gh: string | null): Promise<GhList> {
  if (!gh) return { state: 'missing', install: INSTALL_GH, signIn: SIGN_IN_GH };
  const who = await ghLogin(gh);
  if ('problem' in who) return who.problem;
  const list = await runGh(gh, ['api', '--paginate', 'user/repos?per_page=100&sort=pushed', '--jq', REPO_FIELDS], { timeoutMs: 120000 });
  if (list.code !== 0) return failure(list);
  const repos = parseRepoLines(list.stdout);
  return { state: 'ok', login: who.login, repos: repos.slice(0, MAX_REPOS), truncated: repos.length > MAX_REPOS };
}

// Is this GitHub repo private or public? Asked right before a push, so the
// confirm dialog can say.
export async function repoVisibility(gh: string | null, owner: string, name: string): Promise<string> {
  if (!gh) return 'unknown: GitHub CLI (gh) isn’t installed, so mtos can’t ask GitHub';
  const r = await runGh(gh, ['repo', 'view', `${owner}/${name}`, '--json', 'visibility', '--jq', '.visibility'], { timeoutMs: 30000 });
  if (r.code !== 0) return `unknown: ${isSignedOut(r) ? 'GitHub CLI isn’t signed in' : firstLine(r.stderr) || 'GitHub didn’t say'}`;
  return visibilityLabel(r.stdout.trim().toLowerCase());
}

export function visibilityLabel(v: string): string {
  if (v === 'private') return 'Private: only you, and people you invite, can see it';
  if (v === 'public') return 'Public: anyone on the internet can see it';
  if (v === 'internal') return 'Internal: everyone in its organisation can see it';
  return `unknown (GitHub said "${v.slice(0, 40)}")`;
}

// The folder name a clone gets: the repo's own name. (REPO_NAME allows
// only safe characters, and "." and ".." are refused.)
export function cloneFolderName(fullName: string): string | null {
  if (!isFullName(fullName)) return null;
  return fullName.split('/')[1];
}

// ---- The open project: remotes, branch, what isn't pushed ---------------------------

export interface Remote {
  name: string;
  fetch: string; // where it fetches from
  push: string; // where a push goes (usually the same)
  github: { owner: string; name: string } | null; // when the push goes to GitHub
}

// Which GitHub repository a remote's address points at, if any:
// https://github.com/owner/name(.git), git@github.com:owner/name(.git),
// ssh://git@github.com/owner/name(.git).
const GITHUB_URL =
  /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?github\.com(?::\d+)?\/|[^@/\s:]+@github\.com:)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;

export function githubRepoOf(url: string): { owner: string; name: string } | null {
  const m = GITHUB_URL.exec(url.trim());
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return { owner: m[1], name: m[2] };
}

// An address as it can be shown: a user name and password (or token) in a
// web address are taken out.
export function redactUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^@/\s]*@/i, '$1');
}

// Reads `git remote -v`: "name<TAB>address (fetch)" and "(push)" lines.
// (Those addresses already have the repository's url.insteadOf rules
// applied, so they are where git really goes.)
export function parseRemotes(text: string): Remote[] {
  const found = new Map<string, { fetch?: string; push?: string }>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([^\s-][^\s]*)\t(.+) \((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const entry = found.get(m[1]) ?? {};
    entry[m[3] as 'fetch' | 'push'] = m[2];
    found.set(m[1], entry);
  }
  return [...found].map(([name, e]) => {
    const push = e.push ?? e.fetch ?? '';
    return { name, fetch: e.fetch ?? push, push, github: githubRepoOf(push) };
  });
}

export interface RepoState {
  ok: true;
  hasCommits: boolean;
  commits: number;
  branch: string | null; // null: not on a branch (detached HEAD)
  remotes: Remote[];
  // The remote branch this branch pushes to and compares with, if it has one.
  upstream: { short: string; full: string; remote: string; ref: string; gone: boolean } | null;
  ahead: number | null; // commits here that the upstream doesn't have
  behind: number | null; // commits the upstream has that aren't here
  notOnAnyRemote: number; // commits here that no remote has (as far as git knows)
}

const count = (s: string) => {
  const n = Number(s.trim());
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

// The project's state, from git alone. Nothing is fetched: the counts are as
// of the last time git talked to each remote.
export async function repoState(git: string, root: string): Promise<RepoState | { ok: false; message: string }> {
  const head = await runGit(git, root, ['rev-parse', '--verify', '-q', 'HEAD']);
  const hasCommits = head.code === 0;
  const branchResult = await runGit(git, root, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const branch = branchResult.code === 0 && branchResult.stdout.trim() ? branchResult.stdout.trim() : null;
  const remotesResult = await runGit(git, root, ['remote', '-v']);
  if (remotesResult.code !== 0) return { ok: false, message: firstLine(remotesResult.stderr) || 'git could not list the remotes' };
  const remotes = parseRemotes(remotesResult.stdout);
  const state: RepoState = { ok: true, hasCommits, commits: 0, branch, remotes, upstream: null, ahead: null, behind: null, notOnAnyRemote: 0 };
  if (!hasCommits) return state;
  state.commits = count((await runGit(git, root, ['rev-list', '--count', 'HEAD'])).stdout);
  state.notOnAnyRemote = count((await runGit(git, root, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])).stdout);
  if (!branch) return state;
  const up = await runGit(git, root, [
    'for-each-ref',
    '--format=%(upstream:short)%00%(upstream)%00%(upstream:track)%00%(upstream:remotename)%00%(upstream:remoteref)',
    `refs/heads/${branch}`,
  ]);
  const [short, full, track, remote, ref] = up.stdout.replace(/\r?\n$/, '').split('\0');
  if (up.code === 0 && short && full && remote && ref && ref.startsWith('refs/heads/')) {
    const gone = /\bgone\b/.test(track ?? '');
    state.upstream = { short, full, remote, ref, gone };
    if (!gone) {
      const lr = await runGit(git, root, ['rev-list', '--left-right', '--count', `${full}...HEAD`]);
      const [behind, ahead] = lr.stdout.trim().split(/\s+/);
      if (lr.code === 0) {
        state.ahead = count(ahead ?? '');
        state.behind = count(behind ?? '');
      }
    }
  }
  return state;
}

export interface PushTarget {
  remote: string;
  localBranch: string;
  remoteBranch: string;
  setUpstream: boolean; // link the branch to it, so later counts work
  commits: number; // how many commits the remote doesn't have yet (as far as git knows)
}

// Where a push goes: the branch's own upstream if it has one, otherwise the
// remote you picked (origin, or the only remote, if you didn't).
export function pushTarget(s: RepoState, chosen: string | null): PushTarget | { error: string } {
  if (!s.hasCommits) return { error: 'There are no commits to push yet: commit something first.' };
  if (!s.branch) return { error: 'This project isn’t on a branch (a "detached HEAD"): switch to a branch first.' };
  if (s.remotes.length === 0) return { error: 'This project has no remote to push to.' };
  const up = s.upstream;
  if (up && !up.gone && s.remotes.some((r) => r.name === up.remote)) {
    return { remote: up.remote, localBranch: s.branch, remoteBranch: up.ref.slice('refs/heads/'.length), setUpstream: false, commits: s.ahead ?? 0 };
  }
  const name = chosen ?? (s.remotes.some((r) => r.name === 'origin') ? 'origin' : s.remotes.length === 1 ? s.remotes[0].name : null);
  if (!name || !s.remotes.some((r) => r.name === name)) return { error: 'Pick which remote to push to.' };
  return { remote: name, localBranch: s.branch, remoteBranch: s.branch, setUpstream: true, commits: s.notOnAnyRemote };
}

// Pushes one branch. Up to 5 minutes, for a big first push.
export function pushBranch(git: string, root: string, t: PushTarget): ReturnType<typeof runGit> {
  return runGit(git, root, ['push', ...(t.setUpstream ? ['--set-upstream'] : []), t.remote, `refs/heads/${t.localBranch}:refs/heads/${t.remoteBranch}`], 5 * 60 * 1000);
}

// A name for a new GitHub repository, or why it can't be used.
export function repoNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0) return 'Give the repository a name.';
  if (!REPO_NAME.test(name)) return 'A GitHub repository name can only hold letters, digits, ".", "-" and "_" (up to 100).';
  if (name === '.' || name === '..') return 'That name isn’t allowed on GitHub.';
  if (/\.git$/i.test(name)) return 'Leave ".git" off the end of the name.';
  return null;
}

// The suggested name: the project folder's own name, with anything GitHub
// doesn't allow turned into "-".
export function suggestRepoName(folderName: string): string {
  const name = folderName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100);
  return name && !repoNameProblem(name) ? name : 'my-project';
}

// Creates the GitHub repository, adds it as the remote "origin", and pushes
// the current branch to it (gh does all three).
export function createRepo(gh: string, root: string, name: string, visibility: 'private' | 'public'): Promise<RunResult> {
  return runGh(gh, ['repo', 'create', name, `--${visibility}`, '--source', root, '--remote', 'origin', '--push'], {
    cwd: root,
    timeoutMs: 5 * 60 * 1000,
  });
}

// Clones owner/name into a new folder. Up to 15 minutes, for a big repo.
export function cloneRepo(gh: string, fullName: string, parent: string, dest: string): Promise<RunResult> {
  return runGh(gh, ['repo', 'clone', fullName, dest], { cwd: parent, timeoutMs: 15 * 60 * 1000 });
}
