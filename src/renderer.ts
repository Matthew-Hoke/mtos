// renderer.ts: runs inside the window. It builds the panes: the Proctor and up
// to six smaller panes, and arranges them in one of five layouts you pick in
// the toolbar. Each pane is an xterm.js terminal wired to its own PowerShell
// through window.shells. A sub-agent's pane runs Claude Code inside its
// PowerShell, gets its own colour so you can tell the agents apart, a badge
// that shows how it's doing, and a Stop button.
//
// mtos opens straight to the panes, in your home folder. The house in the
// toolbar opens the Projects page: open a project, clone one of your GitHub
// repos, or upload the open project. The Proctor / Terminal switch picks
// whether the first pane is the Proctor (sub-agents) or a plain PowerShell.

// xterm.js and its fit add-on are loaded by <script> tags in index.html,
// which put Terminal and FitAddon on the page. These two lines only tell
// TypeScript what they look like.
declare const Terminal: typeof import('@xterm/xterm').Terminal;
declare const FitAddon: typeof import('@xterm/addon-fit');

// A sub-agent you approved: main.ts sends a ticket, the page hands it back
// when the pane is ready.
interface ApprovedAgent {
  ticket: string;
  name: string;
  readOnly: boolean;
  model: string | null;
}

// What main.ts says about a project folder (see projects.ts).
interface ProjectCheck {
  ok: boolean;
  folder: string;
  path?: string;
  name?: string;
  problem?: string;
  message?: string;
  canInit?: boolean;
  rules?: 'present' | 'none' | 'missing' | 'outdated';
  rulesFile?: string;
  rulesDone?: 'created' | 'added' | 'updated' | 'skipped' | 'unchanged' | null;
  cancelled?: boolean; // you chose Cancel when asked
  same?: boolean; // it is the project already open
}

type Mode = 'proctor' | 'terminal';
// The settings main.ts keeps (see settings.ts), and what it adds.
type SettingsView = {
  pinned: boolean;
  approveKey: string | null;
  approveAnywhere: boolean;
  approveKeyActive: boolean; // Windows gave mtos the keys (when they work anywhere)
  defaultApproveKey: string;
  settleMs: number; // how long a question must have been on screen
};

// What main.ts says about your GitHub repos (see github.ts).
interface GhRepo {
  fullName: string;
  owner: string;
  name: string;
  visibility: 'private' | 'public' | 'internal';
  pushedAt: string | null;
  description: string | null;
  fork: boolean;
  archived: boolean;
}
type GhList =
  | { state: 'missing'; install: string; signIn: string }
  | { state: 'signed-out'; signIn: string; detail: string }
  | { state: 'error'; message: string }
  | { state: 'ok'; login: string; repos: GhRepo[]; truncated: boolean };

// The open project's remotes and what isn't pushed.
type UploadStatus =
  | { state: 'no-project' }
  | { state: 'error'; message: string }
  | {
      state: 'ok';
      name: string | null;
      root: string;
      hasCommits: boolean;
      commits: number;
      branch: string | null;
      remotes: { name: string; url: string; github: string | null }[];
      upstream: { name: string; gone: boolean } | null;
      ahead: number | null;
      behind: number | null;
      notOnAnyRemote: number;
      suggestedName: string;
      gh: boolean;
    };

interface Outcome {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  folder?: string;
}

interface RecentProject {
  path: string;
  name: string;
  opened: string;
}

// The functions preload.ts hands to the page.
interface Window {
  shells: {
    start(id: number, cols: number, rows: number): void;
    startAgent(id: number, ticket: string, cols: number, rows: number): void;
    write(id: number, data: string): void;
    resize(id: number, cols: number, rows: number): void;
    kill(id: number): void;
    stop(id: number): void;
    reopen(id: number): void;
    stopAll(): void;
    onOutput(callback: (id: number, data: string) => void): void;
    onExit(callback: (id: number) => void): void;
    onReset(callback: (id: number) => void): void;
    onAgentApproved(callback: (agent: ApprovedAgent) => void): void;
    onAgentStatus(callback: (id: number, status: string, open: boolean) => void): void;
  };
  mtosSettings: {
    get(): Promise<SettingsView | null>;
    set(patch: { pinned?: boolean; approveKey?: string | null; approveAnywhere?: boolean }): Promise<{ ok: boolean; message?: string; settings: SettingsView } | null>;
    onApproveKey(callback: () => void): void;
  };
  mtosMode: {
    set(mode: Mode): Promise<{ ok: boolean; mode: Mode; cancelled?: boolean; message?: string; rulesDone?: string | null; rulesFile?: string | null } | null>;
  };
  projects: {
    info(): Promise<{ preset: string | null; open: string | null; name: string | null; home: string; mode: Mode; recents: RecentProject[] } | null>;
    choose(): Promise<string | null>;
    check(folder: string): Promise<ProjectCheck | null>;
    gitInit(folder: string): Promise<ProjectCheck | null>;
    open(folder: string, addRules: boolean): Promise<ProjectCheck | null>;
  };
  github: {
    repos(): Promise<GhList | null>;
    clone(fullName: string): Promise<Outcome | null>;
    status(): Promise<UploadStatus | null>;
    push(remote: string | null): Promise<Outcome | null>;
    create(name: string, visibility: 'private' | 'public'): Promise<Outcome | null>;
  };
}

// A sub-agent's status, as its badge shows it. main.ts sends queued, running,
// passed, failed and stopped; "waiting" (for approval) is seen on the pane's
// own screen; "starting" is the moment before main.ts says which.
type AgentStatus = 'starting' | 'queued' | 'running' | 'waiting' | 'passed' | 'failed' | 'stopped';

const STATUS_TEXT: Record<AgentStatus, string> = {
  starting: 'starting',
  queued: 'queued',
  running: 'running',
  waiting: 'waiting for approval',
  passed: 'passed',
  failed: 'failed',
  stopped: 'stopped',
};

const STATUS_HELP: Record<AgentStatus, string> = {
  starting: 'Being started.',
  queued: 'Waiting for one of the two running sub-agents to end. It starts by itself.',
  running: 'Claude Code is working (or, after it exits, its check is running).',
  waiting: 'Claude Code is asking you to approve something in this pane.',
  passed: 'It ended: Claude Code exited normally, and its check (if it had one) succeeded.',
  failed: 'It ended without passing: Claude Code failed, or its check failed. Its pane says why.',
  stopped: 'You stopped it (or closed mtos). It and everything it started were ended.',
};

// Said done, with its Claude Code still open in the pane.
const OPEN_HELP: Partial<Record<AgentStatus, string>> = {
  passed: 'It said its task is done, and its check (if it had one) succeeded. Its Claude Code is still open: you can keep talking to it here. Stop closes it.',
  failed: 'It said its task is done, but its check failed. Its Claude Code is still open: you can tell it what to fix here. Stop closes it.',
};

const isActiveStatus = (s: AgentStatus | null) => s === 'starting' || s === 'queued' || s === 'running' || s === 'waiting';

interface Pane {
  id: number;
  name: string;
  element: HTMLElement; // the whole pane: title bar + terminal
  term: InstanceType<typeof Terminal>;
  resizeObserver: ResizeObserver;
  color: string | null; // a sub-agent's colour, from AGENT_COLORS
  status: AgentStatus | null; // a sub-agent's status (null for other panes)
  badge: HTMLElement | null;
  stopButton: HTMLButtonElement | null;
  reopenButton: HTMLButtonElement | null; // on an ended sub-agent: continue its conversation
  open: boolean; // it said its task is done, and its Claude Code is still open
  screenCheck: number | null; // a pending look at its screen for a permission prompt
  promptSeen: { sig: string; since: number } | null; // the command question on its screen, and since when
}

const PROCTOR_ID = 1; // main.ts uses the same number
const MAX_SIDE_PANES = 6; // past this the panes get too small to read

const layoutEl = document.getElementById('layout')!;
const newPaneButton = document.getElementById('new-pane') as HTMLButtonElement;
const stopAllButton = document.getElementById('stop-all') as HTMLButtonElement;
const layoutButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#layouts button'));

// The app's colours, from the mtos logo: near-black, off-white, and the orange
// of its cursor bar, which marks the focused pane and the cursor.
const THEME = {
  background: '#0a0a0a',
  foreground: '#ededed',
  cursor: '#ff5a1f',
  cursorAccent: '#0a0a0a',
  selectionBackground: '#5c2a14',
};

// Each sub-agent's pane gets the first of these colours that no open pane is
// using: its title bar, border, tag and cursor all take it. (Orange is left
// out: it already means "focused".)
const AGENT_COLORS = ['#3da9fc', '#2cb67d', '#f25f9c', '#9b7bff', '#f2c94c', '#2ec4c4'];

const panes = new Map<number, Pane>(); // pane number -> pane
const elements = new Map<number, HTMLElement>(); // pane number -> its element, from the moment it exists
const order: number[] = []; // the smaller panes' numbers, in the order the layout places them
let nextId = PROCTOR_ID + 1; // pane numbers are never reused
let zoomedId: number | null = null; // the pane filling the window, if any
let divider: HTMLElement | null = null; // the Proctor's drag handle

// ---- Layouts -------------------------------------------------------------------
//
// Every pane sits in one CSS grid (#layout). A layout is only a recipe for that
// grid: how many rows and columns, how big the Proctor's are, and which cell
// each pane takes. Changing layout never moves a pane's element, so its
// terminal and its PowerShell carry on untouched; they're only refitted.
//
//   auto     The Proctor on the left, the others in a grid on the right. The
//            Proctor gives up room as panes open: 60% of the width with one,
//            down to 40% with six.
//   focus    The Proctor takes 70%; the others stack in one narrow column.
//   columns  Every pane is a tall column; the Proctor's is twice as wide.
//            Five or six smaller panes wrap into two rows.
//   rows     The Proctor across the top; the others in rows of up to three below.
//   grid     Every pane the same size, the Proctor first.

type Preset = 'auto' | 'focus' | 'columns' | 'rows' | 'grid';
const PRESETS: Preset[] = ['auto', 'focus', 'columns', 'rows', 'grid']; // Ctrl+Shift+1 to 5, in this order

interface LayoutChoice {
  preset: Preset;
  // How far you dragged the divider in each layout, as a multiple of that
  // layout's own Proctor size (1 = untouched). It's a multiple, not a fixed
  // size, so in "auto" the Proctor still shrinks as panes open.
  factors: Partial<Record<Preset, number>>;
}

const LAYOUT_KEY = 'mtos.layout'; // where the choice is saved between launches
const MIN_SHARE = 0.2; // the Proctor never gets less than 20% of the room...
const MAX_SHARE = 0.85; // ...or more than 85% while other panes are open
const PAD = 4; // #layout's padding and the gap between panes, as in styles.css
const GAP = 4;

const choice: LayoutChoice = loadLayout();

// The Proctor's share of the width (or, in "rows", the height) before any dragging.
function defaultShare(preset: Preset, n: number): number {
  switch (preset) {
    case 'auto': return [1, 0.6, 0.55, 0.5, 0.48, 0.42, 0.4][n] ?? 0.4;
    case 'focus': return 0.7;
    case 'columns': return 2 / (2 + sideShape('columns', n).cols); // twice as wide as one column
    case 'rows': return n <= 3 ? 0.6 : 0.5;
    case 'grid': return 1 / (n + 1); // not used: in "grid" every pane is the same size
  }
}

function proctorShare(preset: Preset, n: number): number {
  const share = defaultShare(preset, n) * (choice.factors[preset] ?? 1);
  return Math.min(Math.max(share, MIN_SHARE), MAX_SHARE);
}

// How the smaller panes are arranged among themselves.
function sideShape(preset: Preset, n: number): { rows: number; cols: number } {
  switch (preset) {
    case 'focus':
      return { rows: n, cols: 1 };
    case 'columns': {
      const rows = n <= 4 ? 1 : 2;
      return { rows, cols: Math.ceil(n / rows) };
    }
    case 'rows': {
      const cols = Math.min(n, 3);
      return { rows: Math.ceil(n / cols), cols };
    }
    default: {
      // auto: 1 fills the column, 2 stack, 3-4 make a 2x2, 5-6 three rows of two
      const rows = Math.ceil(Math.sqrt(n));
      return { rows, cols: Math.ceil(n / rows) };
    }
  }
}

// Grid sizes are written as "fr" shares. They're scaled up to percentages
// because shares adding up to less than 1 would leave part of the grid empty.
const fr = (share: number) => `minmax(0, ${(share * 100).toFixed(3)}fr)`;

// Puts every pane in its cell for the current layout. Called whenever a pane
// opens or closes, or the layout, the divider or the zoom changes. Each
// terminal notices its new size by itself (ResizeObserver) and refits.
function applyLayout(): void {
  const n = order.length;
  const preset = choice.preset;
  newPaneButton.disabled = n >= MAX_SIDE_PANES;
  for (const button of layoutButtons) {
    const active = button.dataset.preset === preset;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }

  const proctor = elements.get(PROCTOR_ID);
  const sides = order.map((id) => elements.get(id)!);
  const all = proctor ? [proctor, ...sides] : sides;
  // The last pane in a short row stretches across the gap.
  const place = (el: HTMLElement | undefined, row: string, col: number, last: boolean) => {
    if (!el) return;
    el.style.gridRow = row;
    el.style.gridColumn = last ? `${col} / -1` : String(col);
  };

  for (const [id, el] of elements) el.classList.toggle('zoomed', id === zoomedId);
  layoutEl.classList.toggle('has-zoom', zoomedId !== null);

  let columns = 'minmax(0, 1fr)';
  let rows = 'minmax(0, 1fr)';
  let split: 'x' | 'y' | 'none' = 'none'; // where the divider sits: right of the Proctor, below it, or nowhere

  if (zoomedId !== null || n === 0) {
    // One pane fills the window (styles.css hides the others while zoomed).
    for (const el of all) place(el, '1', 1, false);
  } else if (preset === 'grid') {
    const cols = Math.ceil(Math.sqrt(n + 1));
    columns = `repeat(${cols}, minmax(0, 1fr))`;
    rows = `repeat(${Math.ceil((n + 1) / cols)}, minmax(0, 1fr))`;
    all.forEach((el, i) => place(el, String(Math.floor(i / cols) + 1), (i % cols) + 1, i === all.length - 1));
  } else if (preset === 'rows') {
    const share = proctorShare(preset, n);
    const shape = sideShape(preset, n);
    rows = `${fr(share)} repeat(${shape.rows}, ${fr((1 - share) / shape.rows)})`;
    columns = `repeat(${shape.cols}, minmax(0, 1fr))`;
    if (proctor) {
      proctor.style.gridRow = '1';
      proctor.style.gridColumn = '1 / -1';
    }
    sides.forEach((el, i) => place(el, String(Math.floor(i / shape.cols) + 2), (i % shape.cols) + 1, i === n - 1));
    split = 'y';
  } else {
    // auto, focus, columns: the Proctor is the first column, full height.
    const share = proctorShare(preset, n);
    const shape = sideShape(preset, n);
    columns = `${fr(share)} repeat(${shape.cols}, ${fr((1 - share) / shape.cols)})`;
    rows = `repeat(${shape.rows}, minmax(0, 1fr))`;
    if (proctor) {
      proctor.style.gridRow = '1 / -1';
      proctor.style.gridColumn = '1';
    }
    sides.forEach((el, i) => place(el, String(Math.floor(i / shape.cols) + 1), (i % shape.cols) + 2, i === n - 1));
    split = 'x';
  }
  layoutEl.style.gridTemplateColumns = columns;
  layoutEl.style.gridTemplateRows = rows;
  layoutEl.dataset.split = split;
}

function setPreset(preset: Preset): void {
  choice.preset = preset;
  zoomedId = null;
  saveLayout();
  applyLayout();
}

// Reads the saved layout. Anything odd in it is ignored.
function loadLayout(): LayoutChoice {
  const fallback: LayoutChoice = { preset: 'auto', factors: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return fallback;
    const preset = PRESETS.includes(saved.preset) ? (saved.preset as Preset) : 'auto';
    const factors: LayoutChoice['factors'] = {};
    for (const p of PRESETS) {
      const f = saved.factors?.[p];
      if (typeof f === 'number' && Number.isFinite(f) && f > 0.1 && f < 10) factors[p] = f;
    }
    return { preset, factors };
  } catch {
    return fallback;
  }
}

function saveLayout(): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(choice));
  } catch {
    // Not saved; the layout still works for this session.
  }
}

// ---- The divider: drag the Proctor's edge ------------------------------------
//
// While you drag, only the divider moves. The panes resize once, when you let
// go, so the programs in them get one new size instead of dozens.

function startDividerDrag(event: PointerEvent): void {
  const handle = divider;
  const proctor = elements.get(PROCTOR_ID);
  const split = layoutEl.dataset.split;
  if (event.button !== 0 || !handle || !proctor || (split !== 'x' && split !== 'y')) return;
  event.preventDefault(); // keeps the cursor in the terminal you were typing in
  const across = split === 'x';
  const shape = sideShape(choice.preset, order.length);
  const tracks = 1 + (across ? shape.cols : shape.rows);
  const room = (across ? layoutEl.clientWidth : layoutEl.clientHeight) - 2 * PAD - GAP * (tracks - 1);
  const rect = proctor.getBoundingClientRect();
  const startSize = across ? rect.width : rect.height;
  const startPoint = across ? event.clientX : event.clientY;
  let size = startSize;

  handle.setPointerCapture(event.pointerId);
  handle.classList.add('dragging');
  const move = (e: PointerEvent) => {
    const wanted = startSize + (across ? e.clientX : e.clientY) - startPoint;
    size = Math.min(Math.max(wanted, room * MIN_SHARE), room * MAX_SHARE);
    handle.style.transform = across ? `translateX(${size - startSize}px)` : `translateY(${size - startSize}px)`;
  };
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    handle.classList.remove('dragging');
    handle.style.transform = '';
    if (Math.abs(size - startSize) < 2) return; // a click, not a drag
    choice.factors[choice.preset] = size / room / defaultShare(choice.preset, order.length);
    saveLayout();
    applyLayout();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// Double-click the divider: back to the layout's own size.
function resetDivider(): void {
  delete choice.factors[choice.preset];
  saveLayout();
  applyLayout();
}

// ---- Zoom: one pane fills the window -------------------------------------------

function toggleZoom(id: number): void {
  if (!elements.has(id)) return;
  zoomedId = zoomedId === id ? null : id;
  applyLayout();
  panes.get(id)?.term.focus();
  restartPromptClocks(); // panes that were hidden behind it show again
}

// ---- Moving a smaller pane: drag its title bar onto another one -----------------

function startPaneMove(id: number, titleBar: HTMLElement, event: PointerEvent): void {
  if (event.button !== 0 || id === PROCTOR_ID || zoomedId !== null || order.length < 2) return;
  const source = elements.get(id)!;
  const startX = event.clientX;
  const startY = event.clientY;
  let moving = false;
  let target: number | null = null;
  const setTarget = (next: number | null) => {
    if (next === target) return;
    if (target !== null) elements.get(target)?.classList.remove('drop-target');
    target = next;
    if (target !== null) elements.get(target)?.classList.add('drop-target');
  };

  titleBar.setPointerCapture(event.pointerId);
  const move = (e: PointerEvent) => {
    if (!moving && Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return; // still a click
    moving = true;
    source.classList.add('moving');
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.pane');
    const overId = over ? Number(over.dataset.pane) : null;
    setTarget(overId !== null && overId !== id && order.includes(overId) ? overId : null);
  };
  const end = () => {
    titleBar.removeEventListener('pointermove', move);
    titleBar.removeEventListener('pointerup', end);
    titleBar.removeEventListener('pointercancel', end);
    source.classList.remove('moving');
    const swapWith = target;
    setTarget(null);
    if (!moving || swapWith === null) return;
    const a = order.indexOf(id);
    const b = order.indexOf(swapWith);
    if (a < 0 || b < 0) return; // one of them closed meanwhile
    [order[a], order[b]] = [order[b], order[a]];
    applyLayout();
  };
  titleBar.addEventListener('pointermove', move);
  titleBar.addEventListener('pointerup', end);
  titleBar.addEventListener('pointercancel', end);
}

// ---- Panes -----------------------------------------------------------------------

function createPane(id: number, name: string, agent?: ApprovedAgent): void {
  // Build the pane: a title bar (name, sub-agent tag, zoom and close buttons) above the terminal.
  const element = document.createElement('section');
  element.className = id === PROCTOR_ID ? 'pane proctor' : agent ? 'pane agent' : 'pane';
  element.dataset.pane = String(id);
  const color = agent ? pickAgentColor() : null;
  if (color) {
    // Solid colours only: a dark tint of it for the title bar, the colour itself for the rest.
    element.style.setProperty('--agent', color);
    element.style.setProperty('--agent-tint', mix(color, '#141414', 0.2));
  }
  const titleBar = document.createElement('header');
  titleBar.className = 'pane-title';
  if (id !== PROCTOR_ID) titleBar.title = 'Drag onto another pane to swap places. Double-click to fill the window.';
  const labelGroup = document.createElement('div');
  labelGroup.className = 'pane-label';
  const label = document.createElement('span');
  label.className = 'pane-name';
  label.textContent = name; // textContent, never HTML: a name can't inject anything
  labelGroup.append(label);
  let badge: HTMLElement | null = null;
  let stopButton: HTMLButtonElement | null = null;
  let reopenButton: HTMLButtonElement | null = null;
  if (agent) {
    badge = document.createElement('span');
    badge.className = 'pane-status';
    const tag = document.createElement('span');
    tag.className = 'pane-tag';
    tag.textContent = ['sub-agent', agent.readOnly ? 'read-only' : '', agent.model ?? ''].filter(Boolean).join(' · ');
    labelGroup.append(badge, tag);
    stopButton = document.createElement('button');
    stopButton.className = 'pane-stop';
    stopButton.textContent = 'Stop';
    stopButton.title = `Stop ${name} and everything it started. Its pane stays, so you can read it.`;
    reopenButton = document.createElement('button');
    reopenButton.className = 'pane-reopen';
    reopenButton.textContent = 'Reopen';
    reopenButton.hidden = true; // shown once it has ended
    reopenButton.title = `Reopen ${name} where it left off: its conversation continues in this pane, with the same folder, paths and limits.`;
  }
  const zoomButton = document.createElement('button');
  zoomButton.className = 'pane-zoom';
  zoomButton.title = 'Fill the window, or go back (Ctrl+Shift+Enter)';
  const closeButton = document.createElement('button');
  closeButton.className = 'pane-close';
  closeButton.textContent = '×';
  closeButton.title =
    id === PROCTOR_ID ? `Close ${name} (closes the window)` : agent ? `Close ${name} (ends this sub-agent)` : `Close ${name}`;
  titleBar.append(labelGroup, ...(stopButton ? [stopButton] : []), ...(reopenButton ? [reopenButton] : []), zoomButton, closeButton);
  const host = document.createElement('div');
  host.className = 'pane-term';
  element.append(titleBar, host);
  if (id === PROCTOR_ID) {
    // The divider lives on the Proctor's edge, so it moves with it.
    divider = document.createElement('div');
    divider.className = 'divider';
    divider.title = 'Drag to resize the Proctor. Double-click to reset.';
    divider.addEventListener('pointerdown', startDividerDrag);
    divider.addEventListener('dblclick', resetDivider);
    element.append(divider);
  }

  // Put it on the page and lay everything out first, so the terminal is
  // measured at its final size. A new pane ends any zoom, so you see it.
  layoutEl.append(element);
  elements.set(id, element);
  if (id !== PROCTOR_ID) order.push(id);
  zoomedId = null;
  applyLayout();

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 14,
    scrollback: 5000,
    theme: color ? { ...THEME, cursor: color } : THEME,
    // Web links in a program's output (http and https only): hovering shows
    // where one goes, and Ctrl+click opens it in your default browser.
    // main.ts makes sure it never opens inside mtos.
    linkHandler: {
      activate: (event, uri) => {
        if (event.ctrlKey) window.open(uri);
      },
      hover: (_event, uri) => {
        host.title = `${uri}\nCtrl+click to open it in your browser`;
      },
      leave: () => {
        host.removeAttribute('title');
      },
    },
  });
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(host);
  fitAddon.fit(); // work out how many columns and rows fit in this pane

  // Keys -> this pane's PowerShell. Ctrl+C arrives here as the "interrupt" character.
  term.onData((data) => window.shells.write(id, data));

  // Whenever this pane changes size (window resized, layout changed, panes
  // added or closed), refit the grid; a new grid size is passed on to its
  // PowerShell. A pane hidden behind a zoomed one has no size: it keeps its
  // old one until it comes back.
  const resizeObserver = new ResizeObserver(() => {
    if (host.clientWidth > 0 && host.clientHeight > 0) fitAddon.fit();
  });
  resizeObserver.observe(host);
  term.onResize(({ cols, rows }) => window.shells.resize(id, cols, rows));

  closeButton.addEventListener('click', () => closePane(id));
  zoomButton.addEventListener('click', () => toggleZoom(id));
  stopButton?.addEventListener('click', () => window.shells.stop(id));
  reopenButton?.addEventListener('click', () => window.shells.reopen(id));
  const onButton = (event: Event) => !!(event.target as HTMLElement).closest('button');
  // Clicking the title bar puts the cursor in this pane's terminal...
  titleBar.addEventListener('mousedown', (event) => {
    if (onButton(event)) return;
    event.preventDefault();
    term.focus();
  });
  // ...dragging it moves the pane, and double-clicking it zooms.
  titleBar.addEventListener('pointerdown', (event) => {
    if (!onButton(event)) startPaneMove(id, titleBar, event);
  });
  titleBar.addEventListener('dblclick', (event) => {
    if (!onButton(event)) toggleZoom(id);
  });

  const pane: Pane = { id, name, element, term, resizeObserver, color, status: null, badge, stopButton, reopenButton, open: false, screenCheck: null, promptSeen: null };
  panes.set(id, pane);
  if (agent) showStatus(pane, 'starting');
  if (agent) window.shells.startAgent(id, agent.ticket, term.cols, term.rows);
  else window.shells.start(id, term.cols, term.rows);
  term.focus();
}

// The first agent colour no open pane is using (or, with all six in use, the
// one used least).
function pickAgentColor(): string {
  const used = Array.from(panes.values(), (pane) => pane.color);
  const count = (c: string) => used.filter((u) => u === c).length;
  return AGENT_COLORS.reduce((best, c) => (count(c) < count(best) ? c : best));
}

// Mixes two #rrggbb colours: `amount` of the first, the rest of the second.
function mix(a: string, b: string, amount: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(channel(a, i) * amount + channel(b, i) * (1 - amount)).toString(16).padStart(2, '0')).join('');
}

// Opens a new smaller pane, named with the lowest free number.
function openPane(): void {
  if (pageOpen || settingsOpen || order.length >= MAX_SIDE_PANES) return;
  const taken = new Set(Array.from(panes.values(), (pane) => pane.name));
  let n = 2;
  while (taken.has(`Terminal ${n}`)) n++;
  createPane(nextId++, `Terminal ${n}`);
}

// The close button: ends the pane's PowerShell and removes the pane.
// For the Proctor, main.ts closes the whole window once its PowerShell is gone.
function closePane(id: number): void {
  window.shells.kill(id);
  if (id !== PROCTOR_ID) removePane(id);
}

// Removes a pane from the page. If you were typing in it (or nothing had the
// keyboard), the cursor goes to the Proctor. If you were typing somewhere
// else, it stays there: a pane closing in the background never takes it.
function removePane(id: number): void {
  const pane = panes.get(id);
  if (!pane) return;
  const active = document.activeElement;
  const hadKeyboard = pane.element.contains(active) || !active || active === document.body;
  pane.resizeObserver.disconnect();
  if (pane.screenCheck !== null) clearTimeout(pane.screenCheck);
  pane.term.dispose();
  pane.element.remove();
  panes.delete(id);
  elements.delete(id);
  const index = order.indexOf(id);
  if (index >= 0) order.splice(index, 1);
  if (zoomedId === id) zoomedId = null;
  applyLayout(); // the panes left behind move up and grow
  updateStopAll();
  if (hadKeyboard) panes.get(PROCTOR_ID)?.term.focus();
}

// The pane whose terminal has the keyboard, if any.
function focusedPaneId(): number | null {
  for (const [id, el] of elements) if (el.contains(document.activeElement)) return id;
  return null;
}

// ---- Sub-agent status ---------------------------------------------------------

// Shows a sub-agent's status on its badge. An ended one (passed, failed,
// stopped) keeps its colour, so you can still tell which agent it was, and
// swaps its Stop button for Reopen.
function showStatus(pane: Pane, status: AgentStatus, open = false): void {
  pane.status = status;
  pane.open = open && !!OPEN_HELP[status];
  if (pane.badge) {
    pane.badge.textContent = pane.open ? `${STATUS_TEXT[status]} · open` : STATUS_TEXT[status];
    pane.badge.dataset.status = status;
    pane.badge.title = pane.open ? OPEN_HELP[status]! : STATUS_HELP[status];
  }
  pane.element.dataset.status = status;
  pane.element.classList.toggle('ended', !isActiveStatus(status) && !pane.open);
  if (pane.stopButton) {
    pane.stopButton.hidden = !isActiveStatus(status) && !pane.open;
    pane.stopButton.title = pane.open
      ? `Close ${pane.name}'s Claude Code. Its result stays, and Reopen continues it later.`
      : `Stop ${pane.name} and everything it started. Its pane stays, so you can read it.`;
  }
  if (pane.reopenButton) pane.reopenButton.hidden = isActiveStatus(status) || pane.open;
  updateStopAll();
}

// Stop all is there while any sub-agent is queued or running.
function updateStopAll(): void {
  stopAllButton.disabled = ![...panes.values()].some((pane) => isActiveStatus(pane.status));
}

// Claude Code asks before each edit or command with a question such as "Do
// you want to proceed?" above a numbered list starting "1. Yes". While a
// running sub-agent's screen shows one, its badge says "waiting for approval",
// so you can see which pane needs you without reading them all.
const ASKS = /Do you want to\b[^\n]*\?/;
const YES_OPTION = /(?:^|[\s\u2502|>\u276f])1\.\s+Yes\b/m;

function screenAsksApproval(term: Pane['term']): boolean {
  const screen = visibleLines(term).join('\n'); // a question wrapped in a narrow pane still reads whole
  return ASKS.test(screen) && YES_OPTION.test(screen);
}

// Looks at a pane's screen shortly after its output settles: for a command
// question the approve keys could answer (every pane), and for a running
// sub-agent's badge.
function checkScreenSoon(pane: Pane): void {
  if (pane.screenCheck !== null) return;
  pane.screenCheck = window.setTimeout(() => {
    pane.screenCheck = null;
    if (!panes.has(pane.id)) return;
    notePrompt(pane);
    if (pane.status !== 'running' && pane.status !== 'waiting') return;
    const next = screenAsksApproval(pane.term) ? 'waiting' : 'running';
    if (next !== pane.status) showStatus(pane, next);
  }, 80);
}

// main.ts says a sub-agent's status changed.
window.shells.onAgentStatus((id, status, open) => {
  const pane = panes.get(id);
  if (!pane || !(status in STATUS_TEXT)) return;
  showStatus(pane, status as AgentStatus, open);
  if (status === 'running') checkScreenSoon(pane);
});

// PowerShell output -> the right pane's screen.
window.shells.onOutput((id, data) => {
  const pane = panes.get(id);
  if (!pane) return;
  pane.term.write(data, () => checkScreenSoon(pane));
});

// A smaller pane's PowerShell ended by itself (you typed `exit`): close it.
// A sub-agent's pane stays if it was stopped (also a done one's open Claude
// Code), or if its PowerShell ended while it was still running, so you can
// read what happened; × closes it.
window.shells.onExit((id) => {
  if (id === PROCTOR_ID) return;
  const pane = panes.get(id);
  if (pane && (pane.open || pane.status === 'stopped' || pane.status === 'running' || pane.status === 'waiting')) {
    if (pane.screenCheck !== null) clearTimeout(pane.screenCheck);
    pane.screenCheck = null;
    return;
  }
  removePane(id);
});

// The first pane's PowerShell is being restarted (a project opened, or the
// mode changed): clear its screen for the new one.
window.shells.onReset((id) => {
  panes.get(id)?.term.reset();
});

// You approved a sub-agent: give it a pane. main.ts already checked there
// is room, so this doesn't count against the + button's limit.
window.shells.onAgentApproved((agent) => {
  createPane(nextId++, agent.name, agent);
});

// The toolbar. Pressing anything in it with the mouse (a button, the greyed-out
// +, the logo, the empty bar) would take the keyboard away from the terminal
// you were typing in, so the press itself is cancelled; a button's click still
// happens. (styles.css lets presses on the greyed-out + fall through to the
// bar, because a disabled button swallows them.)
document.getElementById('toolbar')!.addEventListener('mousedown', (event) => event.preventDefault());
newPaneButton.addEventListener('click', openPane);
stopAllButton.addEventListener('click', () => window.shells.stopAll());
for (const button of layoutButtons) {
  button.addEventListener('click', () => setPreset(button.dataset.preset as Preset));
}

// Nothing dropped on the window does anything. A browser would open a dropped
// file or link in place of mtos's page (main.ts refuses that too), and a
// terminal would get dropped text typed into it. Both are stopped here, before
// any pane sees the drop, and the mouse shows "not allowed".
for (const type of ['dragenter', 'dragover', 'drop'] as const) {
  window.addEventListener(
    type,
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    },
    true,
  );
}

// The app's own keys, all Ctrl+Shift+something:
//   T          a new pane
//   1 to 5     a layout (auto, focus, columns, rows, grid)
//   Enter      the focused pane fills the window, or goes back
// The listener runs in the "capture" phase, before the focused terminal sees
// the key, so these never reach PowerShell. Holding the keys down acts once.
window.addEventListener(
  'keydown',
  (event) => {
    if (pageOpen || settingsOpen || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
    const digit = /^Digit([1-5])$/.exec(event.code);
    let action: (() => void) | null = null;
    if (event.key.toLowerCase() === 't') action = openPane;
    else if (digit) action = () => setPreset(PRESETS[Number(digit[1]) - 1]);
    else if (event.key === 'Enter') action = () => toggleZoom(focusedPaneId() ?? PROCTOR_ID);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  },
  true,
);


// ---- Proctor mode and Terminal mode ------------------------------------------------------
//
// Proctor mode: the first pane is the Proctor, which can ask for sub-agents
// once a project is open. Terminal mode: every pane is a plain PowerShell,
// "Terminal 1" included, and there are no sub-agents. The choice is saved, like
// the layout. Switching restarts the first pane's PowerShell in its new role
// (main.ts asks first if that would end anything).

const MODE_KEY = 'mtos.mode';
let mode: Mode = localStorage.getItem(MODE_KEY) === 'terminal' ? 'terminal' : 'proctor';
let modeBusy = false;
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#modes button'));
const firstPaneName = () => (mode === 'proctor' ? 'Proctor' : 'Terminal 1');

function showMode(): void {
  document.body.dataset.mode = mode;
  for (const button of modeButtons) {
    const on = button.dataset.mode === mode;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  const first = panes.get(PROCTOR_ID);
  if (first) {
    first.name = firstPaneName();
    first.element.querySelector('.pane-name')!.textContent = first.name;
    first.element.querySelector<HTMLElement>('.pane-close')!.title = `Close ${first.name} (closes the window)`;
  }
  showProjectLabel();
}

async function switchMode(next: Mode): Promise<void> {
  if (next === mode || modeBusy) return;
  modeBusy = true;
  for (const button of modeButtons) button.disabled = true;
  try {
    const result = await window.mtosMode.set(next);
    if (result?.ok) {
      mode = result.mode;
      localStorage.setItem(MODE_KEY, mode);
      showMode();
      if (result.rulesDone) noteRules(result.rulesDone, result.rulesFile ?? null);
    }
  } finally {
    modeBusy = false;
    for (const button of modeButtons) button.disabled = false;
  }
}

for (const button of modeButtons) {
  button.addEventListener('click', () => void switchMode(button.dataset.mode === 'terminal' ? 'terminal' : 'proctor'));
}

// ---- The open project, in the toolbar --------------------------------------------------

let project: { name: string; path: string } | null = null;

// The project's name (its full path when you point at it), or, in Proctor
// mode with none open, a button that says sub-agents need one.
function showProjectLabel(): void {
  const label = byId('project-name');
  label.textContent = project?.name ?? '';
  label.title = project?.path ?? '';
  document.title = project ? `mtos — ${project.name}` : 'mtos';
  byId('no-project').hidden = !(mode === 'proctor' && !project);
}

// A short note after mtos wrote the Proctor's rules into the project.
function noteRules(done: string, file: string | null): void {
  const words = { created: 'wrote the Proctor’s rules to a new', added: 'added the Proctor’s rules to', updated: 'updated the Proctor’s rules in' } as const;
  if (!(done in words)) return;
  document.getElementById('project-note')?.remove();
  const note = document.createElement('span');
  note.id = 'project-note';
  note.textContent = `mtos ${words[done as keyof typeof words]} ${(file ?? 'CLAUDE.md').replace(/\\/g, '/')}`;
  byId('project-name').after(note);
  setTimeout(() => note.remove(), 12000);
}

// ---- The Projects page ---------------------------------------------------------------------
//
// The house opens it over the panes; Back to terminals (or Esc, or the house
// again) closes it. Opening and closing it changes nothing in the panes: they
// keep their size and their programs keep running. Three sections:
//  - Recent projects and Choose a folder. A project must be a git repository
//    (you're offered `git init` if it isn't). In Proctor mode, if it has no
//    CLAUDE.md, mtos writes one with the Proctor's rules; if it has its own,
//    you're asked before they're added.
//  - My GitHub repos, through the GitHub CLI, each with Clone and open.
//  - Upload to GitHub: the open project's remotes and what isn't pushed, with
//    Push, or Create GitHub repo for a project with no remote. main.ts asks
//    you to confirm every push and every new repository.

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const projectsEl = byId('projects');
const homeButton = byId<HTMLButtonElement>('home');
const statusLine = byId('start-status');
let pageOpen = false;
let focusBefore: number | null = null; // the pane that had the keyboard before the page opened
let busy = false;

async function openProjectsPage(): Promise<void> {
  if (pageOpen) return;
  if (settingsOpen) closeSettingsPage();
  pageOpen = true;
  focusBefore = focusedPaneId();
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.classList.add('projects-open');
  projectsEl.hidden = false;
  homeButton.classList.add('active');
  homeButton.setAttribute('aria-pressed', 'true');
  await showRecents();
  (byId('recents').querySelector('button') ?? byId('choose-folder')).focus();
  if (!repos) void loadRepos();
  void refreshUpload(); // git alone, nothing fetched: cheap enough to do every time
}

// Back to the terminals, exactly as they were. Not while a step is running
// (force: the step itself has just opened a project).
function closeProjectsPage(force = false): void {
  if (!pageOpen || (busy && !force)) return;
  pageOpen = false;
  hideNotices();
  projectsEl.hidden = true;
  document.body.classList.remove('projects-open');
  homeButton.classList.remove('active');
  homeButton.setAttribute('aria-pressed', 'false');
  panes.get(focusBefore !== null && panes.has(focusBefore) ? focusBefore : PROCTOR_ID)?.term.focus();
  restartPromptClocks();
}

homeButton.addEventListener('click', () => (pageOpen ? closeProjectsPage() : void openProjectsPage()));
byId('no-project').addEventListener('click', () => void openProjectsPage());
byId('projects-close').addEventListener('click', () => closeProjectsPage());
// Esc closes the page, wherever the keyboard is (a finished step can leave
// it on nothing at all).
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.repeat) return;
  if (pageOpen) {
    event.preventDefault();
    closeProjectsPage();
  } else if (settingsOpen) {
    event.preventDefault();
    closeSettingsPage();
  }
});

// Runs one step at a time: every button and box on the page waits meanwhile
// (and goes back to how it was). `label` shows in that section's status line.
async function step(label: string, work: () => Promise<void>, line: HTMLElement = statusLine): Promise<void> {
  if (busy) return;
  busy = true;
  const controls = [...projectsEl.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')];
  const was = new Map(controls.map((c) => [c, c.disabled]));
  for (const c of controls) c.disabled = true;
  line.textContent = label;
  try {
    await work();
  } catch (err) {
    line.textContent = `Something went wrong: ${(err as Error).message}`;
    return;
  } finally {
    busy = false;
    for (const [c, disabled] of was) c.disabled = disabled;
  }
  if (line.textContent === label) line.textContent = '';
}

function hideNotices(): void {
  byId('problem').hidden = true;
  byId('rules').hidden = true;
}

// A small element with text (always as text, never as HTML).
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

// ---- Recent projects and Choose a folder ----

let current: ProjectCheck | null = null; // the folder being looked at

async function showRecents(): Promise<void> {
  const info = await window.projects.info();
  const list = byId('recents');
  list.replaceChildren();
  const open = info?.open?.toLowerCase();
  for (const recent of info?.recents ?? []) {
    const button = el('button', 'recent');
    button.type = 'button';
    const top = el('span', 'recent-top');
    top.append(el('span', 'recent-name', recent.name));
    if (recent.path.toLowerCase() === open) top.append(el('span', 'recent-open', 'open now'));
    button.append(top, el('span', 'recent-path', recent.path));
    button.addEventListener('click', () => void tryFolder(recent.path));
    const item = el('li');
    item.append(button);
    list.append(item);
  }
  byId('no-recents').hidden = list.childElementCount > 0;
  const now = byId('open-now');
  now.replaceChildren();
  byId('open-path').textContent = project?.path ?? '';
  byId('open-path').hidden = !project;
  if (project) {
    now.append('Open now: ', el('strong', '', project.name));
  } else if (mode === 'proctor') {
    now.textContent = 'No project is open. The terminals work in your home folder, and sub-agents are off until you open one.';
  } else {
    now.textContent = 'No project is open. The terminals work in your home folder.';
  }
}

// A folder was picked: check it, then open it, ask about its rules, or show
// what's wrong with it.
async function tryFolder(folder: string): Promise<void> {
  hideNotices();
  await step('Checking the folder…', () => checkAndDecide(folder));
}

async function checkAndDecide(folder: string): Promise<void> {
  const check = await window.projects.check(folder);
  if (check) await decide(check);
}

async function decide(check: ProjectCheck): Promise<void> {
  current = check;
  if (!check.ok) return showProblem(check);
  if (mode === 'proctor' && (check.rules === 'missing' || check.rules === 'outdated')) return askAboutRules(check);
  await openProject(check.path ?? check.folder, false);
}

function showProblem(check: ProjectCheck): void {
  byId('problem-path').textContent = check.path ?? check.folder;
  byId('problem-text').textContent = check.message ?? 'This folder cannot be opened.';
  byId('init-text').hidden = !check.canInit;
  byId('git-init').hidden = !check.canInit;
  byId('problem').hidden = false;
  byId(check.canInit ? 'git-init' : 'problem-back').focus();
}

function askAboutRules(check: ProjectCheck): void {
  const file = (check.rulesFile ?? 'CLAUDE.md').replace(/\\/g, '/');
  byId('rules-path').textContent = `${check.path} › ${file}`;
  if (check.rules === 'missing') {
    byId('rules-text').textContent =
      `This project already has its own ${file}. Add the Proctor’s rules to the end of it? They tell the Proctor ` +
      '(the Claude Code in the big pane) how to ask for sub-agents. Your own text stays as it is. Without them, the Proctor ' +
      'won’t know how to ask.';
    byId('rules-yes').textContent = 'Add the rules';
    byId('rules-no').textContent = 'Open without them';
  } else {
    byId('rules-text').textContent =
      `This project’s ${file} has an older copy of the Proctor’s rules. Update that part to the current rules? ` +
      'The rest of the file stays as it is.';
    byId('rules-yes').textContent = 'Update the rules';
    byId('rules-no').textContent = 'Keep the old copy';
  }
  byId('rules').hidden = false;
  byId('rules-yes').focus();
}

// Opens the project. main.ts asks first if that would stop sub-agents or end
// a program in the first pane; Cancel leaves everything as it was.
async function openProject(folder: string, addRules: boolean): Promise<void> {
  const result = await window.projects.open(folder, addRules);
  if (!result) return;
  if (result.cancelled) {
    statusLine.textContent = `${result.message ?? 'Not opened.'} Nothing changed.`;
    return;
  }
  if (!result.ok) return showProblem(result);
  if (!result.same) projectOpened(result);
  closeProjectsPage(true);
}

function projectOpened(result: ProjectCheck): void {
  project = { name: result.name ?? result.folder, path: result.path ?? result.folder };
  showProjectLabel();
  if (result.rulesDone) noteRules(result.rulesDone, result.rulesFile ?? null);
}

byId('choose-folder').addEventListener('click', () => {
  hideNotices();
  void step('Choosing a folder…', async () => {
    const folder = await window.projects.choose();
    if (folder) await checkAndDecide(folder);
  });
});
byId('problem-back').addEventListener('click', () => {
  hideNotices();
  byId('choose-folder').focus();
});
byId('git-init').addEventListener('click', () => {
  const target = current;
  if (!target) return;
  hideNotices();
  void step('Running git init…', async () => {
    const check = await window.projects.gitInit(target.path ?? target.folder);
    if (check) await decide(check);
  });
});
byId('rules-yes').addEventListener('click', () => {
  const target = current;
  if (!target) return;
  hideNotices();
  void step('Opening the project…', () => openProject(target.path ?? target.folder, true));
});
byId('rules-no').addEventListener('click', () => {
  const target = current;
  if (!target) return;
  hideNotices();
  void step('Opening the project…', () => openProject(target.path ?? target.folder, false));
});

// ---- My GitHub repos ----

let repos: GhList | null = null;
let reposLoading = false;
const ghStatus = byId('gh-status');
const ghFilter = byId<HTMLInputElement>('gh-filter');

async function loadRepos(): Promise<void> {
  if (reposLoading) return;
  reposLoading = true;
  byId<HTMLButtonElement>('gh-refresh').disabled = true;
  byId('gh-state').replaceChildren();
  byId('gh-repos').replaceChildren();
  ghFilter.hidden = true;
  ghStatus.textContent = 'Asking GitHub for your repos…';
  try {
    repos = await window.github.repos();
  } finally {
    reposLoading = false;
    byId<HTMLButtonElement>('gh-refresh').disabled = false;
  }
  ghStatus.textContent = '';
  showRepos();
}

// A command to run, with a Copy button.
function command(text: string): HTMLElement {
  const row = el('div', 'cmd');
  const copy = el('button', 'small', 'Copy');
  copy.type = 'button';
  copy.title = `Copy “${text}”`;
  copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(text).then(
      () => (copy.textContent = 'Copied'),
      () => (copy.textContent = 'Select it to copy'),
    );
    setTimeout(() => (copy.textContent = 'Copy'), 2000);
  });
  row.append(el('code', '', text), copy);
  return row;
}

// "3 days ago", from an ISO date.
function ago(iso: string | null): string {
  if (!iso) return 'never pushed';
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  const units: [number, string][] = [[31536000, 'year'], [2592000, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [size, unit] of units) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return `updated ${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return 'updated just now';
}

function showRepos(): void {
  const state = byId('gh-state');
  const list = byId('gh-repos');
  state.replaceChildren();
  list.replaceChildren();
  ghFilter.hidden = true;
  if (!repos) return;
  if (repos.state === 'missing') {
    state.append(
      el('p', 'problem-line', 'The GitHub CLI (gh) isn’t installed, so mtos can’t list your repos. Install it with:'),
      command(repos.install),
      el('p', '', 'Then sign in with:'),
      command(repos.signIn),
      el('p', 'quiet', 'Run them in any terminal, one in mtos too. If you just installed it, click Refresh (or restart mtos if it still can’t find it).'),
    );
    return;
  }
  if (repos.state === 'signed-out') {
    state.append(
      el('p', 'problem-line', 'The GitHub CLI is installed, but it isn’t signed in to GitHub. Sign in with:'),
      command(repos.signIn),
      el('p', 'quiet', 'Run it in any terminal, one in mtos too, then click Refresh.'),
    );
    return;
  }
  if (repos.state === 'error') {
    state.append(el('p', 'problem-line', `The GitHub CLI couldn’t list your repos: ${repos.message}`));
    return;
  }
  const n = repos.repos.length;
  state.append(el('p', 'quiet', `Signed in as ${repos.login}. ${n} repo${n === 1 ? '' : 's'}${repos.truncated ? ' (the most recently pushed)' : ''}.`));
  ghFilter.hidden = n === 0;
  for (const repo of repos.repos) {
    const item = el('li', 'repo');
    item.dataset.name = repo.fullName.toLowerCase();
    const main = el('div', 'repo-main');
    const top = el('div', 'repo-top');
    const vis = el('span', 'repo-vis', repo.visibility[0].toUpperCase() + repo.visibility.slice(1));
    vis.dataset.visibility = repo.visibility;
    top.append(el('span', 'repo-name', repo.fullName), vis);
    if (repo.archived) top.append(el('span', 'repo-flag', 'archived'));
    if (repo.fork) top.append(el('span', 'repo-flag', 'fork'));
    const when = el('span', 'repo-date', ago(repo.pushedAt));
    if (repo.pushedAt) when.title = new Date(repo.pushedAt).toLocaleString();
    main.append(top, when);
    const clone = el('button', 'repo-clone small', 'Clone and open');
    clone.type = 'button';
    clone.title = `Clone ${repo.fullName} into a folder you pick, then open it`;
    clone.addEventListener('click', () => void cloneAndOpen(repo.fullName));
    item.append(main, clone);
    list.append(item);
  }
  filterRepos();
}

function filterRepos(): void {
  const words = ghFilter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const item of byId('gh-repos').children as HTMLCollectionOf<HTMLElement>) {
    item.hidden = !words.every((w) => (item.dataset.name ?? '').includes(w));
  }
}

ghFilter.addEventListener('input', filterRepos);
byId('gh-refresh').addEventListener('click', () => void loadRepos());

async function cloneAndOpen(fullName: string): Promise<void> {
  hideNotices();
  await step(`Cloning ${fullName}…`, async () => {
    const result = await window.github.clone(fullName);
    if (!result || result.cancelled) return;
    if (!result.ok || !result.folder) {
      ghStatus.textContent = result.message ?? 'It could not be cloned.';
      return;
    }
    ghStatus.textContent = `Cloned into ${result.folder}.`;
    await checkAndDecide(result.folder);
  }, ghStatus);
}

// ---- Upload to GitHub ----

const upStatus = byId('up-status');

async function refreshUpload(): Promise<void> {
  const s = await window.github.status();
  const body = byId('up-body');
  body.replaceChildren();
  if (!s) return;
  if (s.state === 'no-project') {
    body.append(el('p', 'quiet', 'Open a project first: this part uploads the open project to GitHub.'));
    return;
  }
  if (s.state === 'error') {
    body.append(el('p', 'problem-line', s.message));
    return;
  }
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  body.append(el('p', 'up-branch', !s.hasCommits
    ? 'No commits yet. Commit something first, then upload it.'
    : !s.branch
      ? 'Not on a branch (a “detached HEAD”). Switch to a branch to upload it.'
      : `On branch ${s.branch}, with ${plural(s.commits, 'commit', 'commits')}.`));

  body.append(el('h3', '', 'Remotes'));
  if (s.remotes.length) {
    const list = el('ul', '');
    list.id = 'up-remotes';
    for (const r of s.remotes) {
      const item = el('li');
      item.append(el('span', 'remote-name', r.name), el('span', 'remote-url', r.url));
      if (r.github) item.append(el('span', 'remote-gh', `GitHub: ${r.github}`));
      list.append(item);
    }
    body.append(list);
  } else {
    const none = el('p', '', 'No remote: this project isn’t on GitHub, or anywhere else, yet.');
    none.id = 'up-no-remote';
    body.append(none);
  }

  if (s.hasCommits && s.branch && s.remotes.length) {
    const up = s.upstream;
    let text: string;
    if (up && !up.gone && (s.ahead ?? 0) > 0) {
      text = `${plural(s.ahead!, 'commit', 'commits')} on ${s.branch} ${s.ahead === 1 ? 'isn’t' : 'aren’t'} pushed to ${up.name} yet.`;
    } else if (up && !up.gone) {
      text = `Everything on ${s.branch} is pushed to ${up.name}.`;
    } else if (up) {
      text = `${up.name} is gone from the remote. ${plural(s.notOnAnyRemote, 'commit isn’t', 'commits aren’t')} on any remote.`;
    } else {
      text = `${s.branch} isn’t linked to a branch on a remote yet. ${plural(s.notOnAnyRemote, 'commit isn’t', 'commits aren’t')} on any remote.`;
    }
    if (up && !up.gone && (s.behind ?? 0) > 0) text += ` ${up.name} also has ${plural(s.behind!, 'commit', 'commits')} that aren’t here.`;
    const pushed = el('p', '', text);
    pushed.id = 'up-pushed';
    body.append(pushed, el('p', 'quiet', 'As of the last time git talked to the remote: mtos doesn’t fetch.'));
    const pushable = !up || up.gone || (s.ahead ?? 0) > 0;
    if (pushable) {
      const actions = el('div', 'actions');
      let pick: HTMLSelectElement | null = null;
      if ((!up || up.gone) && s.remotes.length > 1) {
        pick = el('select', '');
        pick.id = 'up-remote';
        pick.setAttribute('aria-label', 'Remote to push to');
        for (const r of s.remotes) pick.append(new Option(r.name, r.name, false, r.name === 'origin'));
        actions.append(pick);
      }
      const push = el('button', '', `Push ${s.branch}`);
      push.type = 'button';
      push.id = 'up-push';
      push.addEventListener('click', () => void step('Pushing…', async () => {
        const result = await window.github.push(pick ? pick.value : null);
        await refreshUpload();
        upStatus.textContent = result?.message ?? '';
      }, upStatus));
      actions.append(push);
      body.append(actions);
    }
  }

  if (!s.remotes.length && s.hasCommits && s.branch) {
    const form = el('div', 'create');
    const nameLabel = el('label', '', 'Name on GitHub');
    const name = el('input', '');
    name.id = 'up-name';
    name.type = 'text';
    name.value = s.suggestedName;
    name.spellcheck = false;
    nameLabel.append(name);
    const choice = el('div', 'visibility');
    choice.setAttribute('role', 'radiogroup');
    choice.setAttribute('aria-label', 'Who can see it');
    for (const [value, words] of [['private', 'Private: only you, and people you invite, can see it'], ['public', 'Public: anyone on the internet can see it']] as const) {
      const option = el('label', '');
      const radio = el('input', '');
      radio.type = 'radio';
      radio.name = 'up-visibility';
      radio.id = `up-${value}`;
      radio.value = value;
      radio.checked = value === 'private'; // private unless you choose otherwise
      option.append(radio, ` ${words}`);
      choice.append(option);
    }
    const create = el('button', '', 'Create GitHub repo and push');
    create.type = 'button';
    create.id = 'up-create';
    create.disabled = !s.gh;
    create.addEventListener('click', () => void step('Creating the repo…', async () => {
      const visibility = byId<HTMLInputElement>('up-public').checked ? 'public' : 'private';
      const result = await window.github.create(name.value.trim(), visibility);
      await refreshUpload();
      upStatus.textContent = result?.message ?? '';
    }, upStatus));
    form.append(nameLabel, choice, create);
    if (!s.gh) form.append(el('p', 'quiet', 'This needs the GitHub CLI (gh): see My GitHub repos for how to install it.'));
    body.append(form);
  }
}

// ---- Settings: the pin, and the keys that approve a command -----------------------------
//
// The pin keeps mtos on top of every other window (main.ts does it). The
// approve keys answer "1. Yes" to a command question from Claude Code ("Do you
// want to proceed?" under "Bash command" or "PowerShell command"), by pressing
// Enter in that pane. They only do it when it's clear and safe:
//  - a command question, never a file edit or any other question;
//  - the highlight is on "1. Yes", so Enter picks Yes;
//  - the question has been on screen for a moment (settleMs), so keys pressed
//    just as a new one appears don't approve something you haven't read;
//  - the pane you last typed in comes first; otherwise the only pane asking;
//    with several asking, you click the one you mean;
//  - a pane you can see: no page over the panes, not behind a zoomed pane, and
//    mtos not minimized.
// Where the keys work (only in mtos, or anywhere) is a setting: "anywhere"
// means Windows hands them to main.ts, which tells this page.

const settingsEl = byId('settings');
const settingsButton = byId<HTMLButtonElement>('settings-button');
const pinButton = byId<HTMLButtonElement>('pin');
const settingsLine = byId('settings-status');
const toastEl = byId('toast');
let settingsState: SettingsView | null = null;
let settingsOpen = false;
let capturing = false; // waiting for you to press the new approve keys
let toastTimer = 0;

// A short note at the bottom of the window, gone after a few seconds.
function toast(text: string): void {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 4500);
}

// Shows the settings everywhere they appear: the pin, and the Settings page.
function showSettings(): void {
  const s = settingsState;
  if (!s) return;
  pinButton.classList.toggle('active', s.pinned);
  pinButton.setAttribute('aria-pressed', String(s.pinned));
  pinButton.title = s.pinned ? 'Pinned: mtos stays on top of every other window. Click to unpin.' : 'Keep mtos on top of every other window';
  byId<HTMLInputElement>('set-pin').checked = s.pinned;
  byId('approve-keys').textContent = s.approveKey ?? 'Off';
  byId('approve-keys').classList.toggle('off', !s.approveKey);
  byId<HTMLButtonElement>('approve-off').disabled = !s.approveKey;
  const reset = byId<HTMLButtonElement>('approve-default');
  reset.textContent = `Use ${s.defaultApproveKey}`;
  reset.hidden = s.approveKey === s.defaultApproveKey;
  byId<HTMLInputElement>('approve-in-mtos').checked = !s.approveAnywhere;
  byId<HTMLInputElement>('approve-anywhere').checked = s.approveAnywhere;
}

// Changes some settings through main.ts, which checks them. `done` is the line
// to show when it worked.
async function changeSetting(patch: { pinned?: boolean; approveKey?: string | null; approveAnywhere?: boolean }, done = ''): Promise<boolean> {
  const result = await window.mtosSettings.set(patch);
  if (!result) return false;
  settingsState = result.settings;
  showSettings();
  const line = result.message ?? done;
  if (settingsOpen) settingsLine.textContent = line;
  else if (line) toast(line);
  return result.ok;
}

async function openSettingsPage(): Promise<void> {
  if (settingsOpen) return;
  if (pageOpen) {
    if (busy) return;
    closeProjectsPage();
  }
  settingsOpen = true;
  focusBefore = focusedPaneId();
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.classList.add('settings-open');
  settingsEl.hidden = false;
  settingsButton.classList.add('active');
  settingsButton.setAttribute('aria-pressed', 'true');
  settingsState = (await window.mtosSettings.get()) ?? settingsState;
  showSettings();
  const s = settingsState;
  settingsLine.textContent =
    s && s.approveAnywhere && s.approveKey && !s.approveKeyActive
      ? `Windows didn’t give mtos ${s.approveKey}: another program already has those keys. Pick others, or let them work only in mtos.`
      : '';
  byId('set-pin').focus();
}

function closeSettingsPage(): void {
  if (!settingsOpen) return;
  stopCapture();
  settingsOpen = false;
  settingsEl.hidden = true;
  document.body.classList.remove('settings-open');
  settingsButton.classList.remove('active');
  settingsButton.setAttribute('aria-pressed', 'false');
  panes.get(focusBefore !== null && panes.has(focusBefore) ? focusBefore : PROCTOR_ID)?.term.focus();
  restartPromptClocks();
}

settingsButton.addEventListener('click', () => (settingsOpen ? closeSettingsPage() : void openSettingsPage()));
byId('settings-close').addEventListener('click', () => closeSettingsPage());
pinButton.addEventListener('click', () => void changeSetting({ pinned: !settingsState?.pinned }));
byId<HTMLInputElement>('set-pin').addEventListener('change', (event) => {
  void changeSetting({ pinned: (event.target as HTMLInputElement).checked });
});
for (const id of ['approve-in-mtos', 'approve-anywhere']) {
  byId<HTMLInputElement>(id).addEventListener('change', () => {
    const anywhere = byId<HTMLInputElement>('approve-anywhere').checked;
    void changeSetting(
      { approveAnywhere: anywhere },
      anywhere ? 'The approve keys now work in every program.' : 'The approve keys now work only while mtos is in front.',
    );
  });
}
byId('approve-off').addEventListener('click', () => void changeSetting({ approveKey: null }, 'The approve keys are off.'));
byId('approve-default').addEventListener('click', () => {
  const key = settingsState?.defaultApproveKey ?? null;
  void changeSetting({ approveKey: key }, `The approve keys are now ${key}.`);
});
byId('approve-change').addEventListener('click', () => {
  capturing = true;
  byId('approve-capture').hidden = false;
  byId('approve-keys').classList.add('capturing');
  settingsLine.textContent = '';
});

function stopCapture(): void {
  capturing = false;
  byId('approve-capture').hidden = true;
  byId('approve-keys').classList.remove('capturing');
}

// The keys of a key press, written as settings.ts expects ("Ctrl+Shift+Y"),
// or null for keys that can't be used. The key's place on the keyboard counts
// (event.code), not the letter it types, so a keyboard layout can't change it.
function comboOf(event: KeyboardEvent): string | null {
  const key = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit([0-9])$/.exec(event.code)?.[1] ?? /^(F(?:[1-9]|1[0-2]))$/.exec(event.code)?.[1];
  if (!key || event.metaKey) return null;
  return [event.ctrlKey ? 'Ctrl' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
}

// Every key press passes here first (the "capture" phase), before a terminal
// or the page sees it: while you choose new keys, and to catch the approve keys.
window.addEventListener(
  'keydown',
  (event) => {
    if (capturing) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return; // still holding the modifiers
      stopCapture();
      if (event.key === 'Escape') {
        settingsLine.textContent = 'Nothing changed.';
        return;
      }
      const combo = comboOf(event);
      if (!combo) {
        settingsLine.textContent = 'That key can’t be used: end with a letter, a digit or one of F1 to F12. Click Change keys to try again.';
        return;
      }
      void changeSetting({ approveKey: combo }, `The approve keys are now ${combo}.`).then((ok) => {
        if (!ok) settingsLine.textContent += ' Click Change keys to try again.';
      });
      return;
    }
    const s = settingsState;
    if (!s?.approveKey || comboOf(event) !== s.approveKey) return;
    event.preventDefault();
    event.stopPropagation(); // never reaches a terminal
    // With "anywhere", Windows gives the keys to main.ts, which tells this page.
    if (!event.repeat && !(s.approveAnywhere && s.approveKeyActive)) approveCommand();
  },
  true,
);
window.mtosSettings.onApproveKey(() => approveCommand());

// ---- Finding a command question on a pane's screen ----

type CommandQuestion = { sig: string; command: string; onYes: boolean };
const EDGES = /^[\s│|]+|[\s│|]+$/g; // spaces and the box's side lines
const POINTER = /^[❯›>]/; // Claude Code's highlight: ❯, or › or > where the font lacks it

// The screen's lines, with a line too long for the pane (which the terminal
// wraps onto the next row) joined back into one, so a long PowerShell prompt
// still reads as one "PS C:\...>" line.
function visibleLines(term: Pane['term']): string[] {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let y = buffer.baseY; y < buffer.baseY + term.rows; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const next = buffer.getLine(y + 1);
    const text = line.translateToString(!(next && next.isWrapped));
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.map((line) => line.replace(EDGES, ''));
}

// The command question at the bottom of a pane's screen, if there is one:
// "Bash command" (or "PowerShell command"), the command, "Do you want to
// proceed?", then the answers, "1. Yes" first.
function commandQuestion(term: Pane['term']): CommandQuestion | null {
  const lines = visibleLines(term);
  let ask = -1;
  for (let i = lines.length - 1; i >= 0 && ask < 0; i--) if (/^Do you want to proceed\?$/.test(lines[i])) ask = i;
  if (ask < 0) return null;
  let title = -1;
  for (let i = ask - 1; i >= Math.max(0, ask - 40) && title < 0; i--) {
    if (/^(?:Bash|PowerShell) command\b/.test(lines[i])) title = i;
    else if (/^Do you want to\b/.test(lines[i])) break; // another question's
  }
  if (title < 0) return null;
  const yes = lines.slice(ask + 1, ask + 4).findIndex((line) => /^(?:[❯›>]\s*)?1\.\s+Yes\b/.test(line));
  if (yes < 0) return null;
  // Only a question that is still the last thing on screen: with a
  // PowerShell prompt or much else below it, it is an old one.
  const below = lines.slice(ask + 2 + yes);
  if (below.some((line) => /^PS [A-Za-z]:\\.*>/.test(line)) || below.filter((line) => line.trim()).length > 6) return null;
  const command = lines.slice(title + 1, ask).map((line) => line.trim()).filter(Boolean)[0] ?? '';
  return { sig: lines.slice(title, ask).join('\n'), command, onYes: POINTER.test(lines[ask + 1 + yes]) };
}

// Notes when a command question appeared on a pane's screen (a new one starts
// its own clock).
function notePrompt(pane: Pane): void {
  const question = commandQuestion(pane.term);
  if (!question) pane.promptSeen = null;
  else if (pane.promptSeen?.sig !== question.sig) pane.promptSeen = { sig: question.sig, since: Date.now() };
}

// Panes that were hidden (by a page, a zoomed pane, or a minimized window)
// show again: their questions count as new from now.
function restartPromptClocks(): void {
  const now = Date.now();
  for (const pane of panes.values()) if (pane.promptSeen) pane.promptSeen.since = now;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') restartPromptClocks();
});

// The approve keys were pressed: answer "1. Yes" in the right pane, if that's
// clear and safe (see the top of this section). Says what it did either way.
function approveCommand(): void {
  if (pageOpen || settingsOpen) {
    toast('Nothing was sent: a page covers the terminals, so you can’t see what you’d approve. Close it first.');
    return;
  }
  if (document.visibilityState === 'hidden') {
    toast('Nothing was sent: mtos is minimized, so you can’t see what you’d approve.');
    return;
  }
  const asking: { pane: Pane; question: CommandQuestion }[] = [];
  for (const pane of panes.values()) {
    if (!pane.element.getClientRects().length) continue; // behind a zoomed pane
    const question = commandQuestion(pane.term);
    if (question) asking.push({ pane, question });
  }
  const focused = focusedPaneId();
  const target = asking.find((a) => a.pane.id === focused) ?? (asking.length === 1 ? asking[0] : null);
  if (!target) {
    toast(
      asking.length === 0
        ? 'Nothing to approve: no pane you can see is asking to run a command.'
        : `${asking.length} panes are asking to run a command. Click the one you mean, then press the keys again.`,
    );
    return;
  }
  const { pane, question } = target;
  if (!question.onYes) {
    toast(`Nothing was sent: in ${pane.name}, the highlight isn’t on “1. Yes”.`);
    return;
  }
  const seen = pane.promptSeen?.sig === question.sig ? pane.promptSeen.since : null;
  if (seen === null || Date.now() - seen < (settingsState?.settleMs ?? 600)) {
    if (seen === null) pane.promptSeen = { sig: question.sig, since: Date.now() };
    toast(`Nothing was sent: the question in ${pane.name} has only just appeared. Read it, then press the keys again.`);
    return;
  }
  window.shells.write(pane.id, '\r'); // Enter picks the highlighted answer: 1. Yes
  pane.promptSeen = null; // pressing again before the question goes can't answer twice
  pane.element.classList.remove('approved');
  void pane.element.offsetWidth; // restart the flash
  pane.element.classList.add('approved');
  window.setTimeout(() => pane.element.classList.remove('approved'), 900);
  const shown = question.command.length > 70 ? `${question.command.slice(0, 69)}…` : question.command;
  toast(`Approved in ${pane.name}: ${shown}`);
}

// ---- Starting up ---------------------------------------------------------------------------
//
// mtos opens straight to the panes. A project given when it started
// (--project or MTOS_PROJECT) is opened first, so the first pane starts in
// it; if it can't be opened as it is, the Projects page says why.
async function start(): Promise<void> {
  settingsState = await window.mtosSettings.get();
  showSettings();
  const info = await window.projects.info();
  if (info && info.mode !== mode) {
    const result = await window.mtosMode.set(mode);
    if (!result?.ok) mode = info.mode;
  }
  showMode();
  const preset = info?.preset;
  const check = preset ? await window.projects.check(preset) : null;
  if (check?.ok && !(mode === 'proctor' && (check.rules === 'missing' || check.rules === 'outdated'))) {
    const result = await window.projects.open(check.path ?? check.folder, false);
    if (result?.ok) projectOpened(result);
    createPane(PROCTOR_ID, firstPaneName());
    if (result && !result.ok) {
      await openProjectsPage();
      showProblem(result);
    }
    return;
  }
  createPane(PROCTOR_ID, firstPaneName());
  if (check) {
    await openProjectsPage();
    await step('Checking the folder…', () => decide(check));
  }
}

void start();
