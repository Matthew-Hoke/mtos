// permissions.ts: turns the paths a sub-agent owns into Claude Code permission
// rules, so its edits there go through without asking you. Every command, and
// any edit anywhere else, still asks (the sub-agent runs in normal permission
// mode). No Electron here, so the tests can load it with plain Node.
//
// Claude Code reads these rules like .gitignore lines, and on Windows it
// matches paths in a POSIX form: C:\proj\src becomes /c/proj/src, and a rule
// for an absolute path starts with //. So:
//   C:\proj\style.css  ->  Edit(//c/proj/style.css)  and  Edit(//c/proj/style.css/**)
// The second rule covers everything inside it when the path is a folder (or
// becomes one). An Edit rule also covers Write and NotebookEdit.

// Characters a rule would read as part of a pattern (* ? [ ] { } !), that
// could end the rule early (parentheses), or that escape the next one (\).
// A path holding one gets no rule: edits there keep asking, which is safe.
const PATTERN_CHARS = /[*?[\]{}()!\\#]/;

// An absolute Windows path as Claude Code matches it, or null if it can't be
// written as a rule safely.
export function rulePath(abs: string): string | null {
  const m = /^([A-Za-z]):[\\/]+(.+)$/.exec(abs);
  if (!m) return null; // not a drive path (a network path, say): no rule
  const rest = m[2].split(/[\\/]+/).filter(Boolean).join('/');
  if (!rest || PATTERN_CHARS.test(rest) || /[\u0000-\u001f]/.test(rest)) return null;
  return `//${m[1].toLowerCase()}/${rest}`;
}

// The allow rules for a sub-agent's owned paths, and the paths that got none.
export function editRules(owns: string[]): { rules: string[]; skipped: string[] } {
  const rules: string[] = [];
  const skipped: string[] = [];
  for (const p of owns) {
    const r = rulePath(p);
    if (r) rules.push(`Edit(${r})`, `Edit(${r}/**)`);
    else skipped.push(p);
  }
  return { rules, skipped };
}

// A deny rule for the app's own folder in the project. Deny rules beat allow
// rules, so even a sub-agent that owns the whole project (".") can't edit
// mtos's scripts, task files or results there: those edits are refused.
export function protectRules(appFolder: string): string[] {
  const r = rulePath(appFolder);
  return r ? [`Edit(${r})`, `Edit(${r}/**)`] : [];
}
