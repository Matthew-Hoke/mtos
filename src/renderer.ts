// renderer.ts: runs inside the window. It builds the panes: the Proctor and up
// to six smaller panes, and arranges them in one of five layouts you pick in
// the toolbar. Each pane is an xterm.js terminal wired to its own PowerShell
// through window.shells. A sub-agent's pane runs Claude Code inside its
// PowerShell, and gets its own colour so you can tell the agents apart.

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

// The nine functions preload.ts hands to the page.
interface Window {
  shells: {
    start(id: number, cols: number, rows: number): void;
    startAgent(id: number, ticket: string, cols: number, rows: number): void;
    write(id: number, data: string): void;
    resize(id: number, cols: number, rows: number): void;
    kill(id: number): void;
    onOutput(callback: (id: number, data: string) => void): void;
    onExit(callback: (id: number) => void): void;
    onAgentApproved(callback: (agent: ApprovedAgent) => void): void;
    onAgentEnded(callback: (id: number, exitCode: number | null) => void): void;
  };
}

interface Pane {
  id: number;
  name: string;
  element: HTMLElement; // the whole pane: title bar + terminal
  term: InstanceType<typeof Terminal>;
  resizeObserver: ResizeObserver;
  color: string | null; // a sub-agent's colour, from AGENT_COLORS
}

const PROCTOR_ID = 1; // main.ts uses the same number
const MAX_SIDE_PANES = 6; // past this the panes get too small to read

const layoutEl = document.getElementById('layout')!;
const newPaneButton = document.getElementById('new-pane') as HTMLButtonElement;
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
  if (agent) {
    const tag = document.createElement('span');
    tag.className = 'pane-tag';
    tag.textContent = ['sub-agent', agent.readOnly ? 'read-only' : '', agent.model ?? ''].filter(Boolean).join(' · ');
    labelGroup.append(tag);
  }
  const zoomButton = document.createElement('button');
  zoomButton.className = 'pane-zoom';
  zoomButton.title = 'Fill the window, or go back (Ctrl+Shift+Enter)';
  const closeButton = document.createElement('button');
  closeButton.className = 'pane-close';
  closeButton.textContent = '×';
  closeButton.title =
    id === PROCTOR_ID ? 'Close the Proctor (closes the window)' : agent ? `Close ${name} (ends this sub-agent)` : `Close ${name}`;
  titleBar.append(labelGroup, zoomButton, closeButton);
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
  // Clicking the title bar puts the cursor in this pane's terminal...
  titleBar.addEventListener('mousedown', (event) => {
    if (event.target === closeButton || event.target === zoomButton) return;
    event.preventDefault();
    term.focus();
  });
  // ...dragging it moves the pane, and double-clicking it zooms.
  titleBar.addEventListener('pointerdown', (event) => {
    if (event.target !== closeButton && event.target !== zoomButton) startPaneMove(id, titleBar, event);
  });
  titleBar.addEventListener('dblclick', (event) => {
    if (event.target !== closeButton && event.target !== zoomButton) toggleZoom(id);
  });

  panes.set(id, { id, name, element, term, resizeObserver, color });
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
  if (order.length >= MAX_SIDE_PANES) return;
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
  pane.term.dispose();
  pane.element.remove();
  panes.delete(id);
  elements.delete(id);
  const index = order.indexOf(id);
  if (index >= 0) order.splice(index, 1);
  if (zoomedId === id) zoomedId = null;
  applyLayout(); // the panes left behind move up and grow
  if (hadKeyboard) panes.get(PROCTOR_ID)?.term.focus();
}

// The pane whose terminal has the keyboard, if any.
function focusedPaneId(): number | null {
  for (const [id, el] of elements) if (el.contains(document.activeElement)) return id;
  return null;
}

// PowerShell output -> the right pane's screen.
window.shells.onOutput((id, data) => panes.get(id)?.term.write(data));

// A smaller pane's PowerShell ended by itself (you typed `exit`): close it.
window.shells.onExit((id) => {
  if (id !== PROCTOR_ID) removePane(id);
});

// A sub-agent's claude exited. run-agent.ps1 has already printed an "agent
// ended" line, and the pane carries on as a normal PowerShell; only the tag
// changes. It keeps its colour, so you can still tell which agent it was.
window.shells.onAgentEnded((id, exitCode) => {
  const pane = panes.get(id);
  if (!pane) return;
  pane.element.classList.add('ended');
  const tag = pane.element.querySelector('.pane-tag');
  if (tag) tag.textContent = exitCode === 0 ? 'ended' : 'ended · failed';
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
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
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

// Start with the Proctor, which fills the window until other panes open.
createPane(PROCTOR_ID, 'Proctor');
