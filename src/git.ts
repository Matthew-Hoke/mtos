// git.ts: finds programs on PATH and runs git for mtos.
//
// mtos uses git for two things: to check that a project folder is a git
// repository, and to see what a sub-agent changed. It runs git.exe directly
// (no shell), with a few settings that keep it quiet and harmless:
//  - core.fsmonitor=false: a repository's own settings could name a program
//    for git to run as a "file system monitor"; this turns that off;
//  - GIT_OPTIONAL_LOCKS=0: looking never locks the repository, so it can't
//    get in the way of a sub-agent's own git commands;
//  - GIT_TERMINAL_PROMPT=0: git never waits for a password.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

// The first folder on PATH holding this program, or null. Only the exact
// file name counts (so "claude.exe", never a claude.cmd that cmd.exe would run).
export function findOnPath(exe: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = dir && path.join(dir, exe);
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export interface GitResult {
  code: number; // 0 means it worked
  stdout: string;
  stderr: string;
}

export function runGit(git: string, cwd: string, args: string[], timeoutMs = 15000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      git,
      ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args],
      {
        cwd,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}
