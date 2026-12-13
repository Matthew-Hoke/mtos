// settings.ts: mtos's own settings, kept in settings.json in Electron's
// settings folder (%APPDATA%\agent-terminal). No window code, so it can be
// tested on its own.
//   pinned           mtos stays on top of every other window
//   approveKey       the keys that answer "1. Yes" to a command question from
//                    Claude Code, such as "Ctrl+Shift+Y" (null: turned off)
//   approveAnywhere  whether those keys also work while another program is in
//                    front (Windows hands them to mtos), or only inside mtos

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface Settings {
  pinned: boolean;
  approveKey: string | null;
  approveAnywhere: boolean;
}

export const DEFAULT_APPROVE_KEY = 'Ctrl+Shift+Y';
export const DEFAULTS: Readonly<Settings> = { pinned: false, approveKey: DEFAULT_APPROVE_KEY, approveAnywhere: false };

const MODIFIERS = ['Ctrl', 'Alt', 'Shift'];
const KEY = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-2]))$/;

// Keys that already mean something: mtos's own, and copy and paste.
function takenBy(combo: string): string | null {
  if (combo === 'Ctrl+Shift+T') return 'mtos already uses Ctrl+Shift+T to open a new pane.';
  const layout = /^Ctrl\+Shift\+([1-5])$/.exec(combo);
  if (layout) return `mtos already uses Ctrl+Shift+${layout[1]} to pick a layout.`;
  if (combo === 'Ctrl+Shift+C') return 'Ctrl+Shift+C copies in many terminals.';
  if (combo === 'Ctrl+Shift+V') return 'Ctrl+Shift+V pastes in many terminals.';
  return null;
}

// Why a key combination can't be used, or null if it can. A combination is
// written the way Electron and people both read it: the modifiers in the order
// Ctrl, Alt, Shift, then one key (a letter, a digit or F1 to F12).
export function keyComboProblem(combo: unknown): string | null {
  if (typeof combo !== 'string' || combo.length === 0 || combo.length > 40) return 'That isn’t a key combination.';
  const parts = combo.split('+');
  const key = parts.pop() ?? '';
  if (!KEY.test(key)) return 'End it with a letter, a digit or one of F1 to F12.';
  if (parts.some((m) => !MODIFIERS.includes(m)) || parts.join('+') !== MODIFIERS.filter((m) => parts.includes(m)).join('+')) {
    return 'Write it as Ctrl, Alt and Shift (in that order), then the key.';
  }
  if (parts.length < 2) {
    return 'Hold at least two of Ctrl, Alt and Shift with it, so it can’t get in the way of typing or of a terminal’s own keys, such as Ctrl+C.';
  }
  return takenBy(combo);
}

// The saved settings. Anything missing or wrong falls back to its default,
// one setting at a time.
export function loadSettings(file: string): Settings {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    // No file yet, or not JSON: the defaults.
  }
  return {
    pinned: typeof raw.pinned === 'boolean' ? raw.pinned : DEFAULTS.pinned,
    approveKey: raw.approveKey === null ? null : keyComboProblem(raw.approveKey) === null ? (raw.approveKey as string) : DEFAULTS.approveKey,
    approveAnywhere: typeof raw.approveAnywhere === 'boolean' ? raw.approveAnywhere : DEFAULTS.approveAnywhere,
  };
}

// Saves them in one go: written to a temporary file, then renamed over the old
// one, so a crash halfway never leaves half a file.
export function saveSettings(file: string, settings: Settings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const { pinned, approveKey, approveAnywhere } = settings;
  fs.writeFileSync(temp, JSON.stringify({ pinned, approveKey, approveAnywhere }, null, 2) + '\n');
  fs.renameSync(temp, file);
}
