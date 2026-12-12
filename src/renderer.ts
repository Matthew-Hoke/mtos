// renderer.ts: runs inside the window. It builds the panes: the Proctor on
// the left, and up to six smaller panes in a grid on the right. Each pane is
// an xterm.js terminal wired to its own PowerShell through window.shells. A
// sub-agent's pane runs Claude Code inside its PowerShell, and gets its own
// colour so you can tell the agents apart at a glance.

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

const proctorColumn = document.getElementById('proctor-column')!;
const sideGrid = document.getElementById('side-grid')!;
const newPaneButton = document.getElementById('new-pane') as HTMLButtonElement;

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
let nextId = PROCTOR_ID + 1; // pane numbers are never reused

function createPane(id: number, name: string, parent: HTMLElement, agent?: ApprovedAgent): void {
  // Build the pane: a title bar (name, sub-agent tag, close button) above the terminal.
  const element = document.createElement('section');
  element.className = id === PROCTOR_ID ? 'pane proctor' : agent ? 'pane agent' : 'pane';
  const color = agent ? pickAgentColor() : null;
  if (color) {
    // Solid colours only: a dark tint of it for the title bar, the colour itself for the rest.
    element.style.setProperty('--agent', color);
    element.style.setProperty('--agent-tint', mix(color, '#141414', 0.2));
  }
  const titleBar = document.createElement('header');
  titleBar.className = 'pane-title';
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
  const closeButton = document.createElement('button');
  closeButton.className = 'pane-close';
  closeButton.textContent = '×';
  closeButton.title =
    id === PROCTOR_ID ? 'Close the Proctor (closes the window)' : agent ? `Close ${name} (ends this sub-agent)` : `Close ${name}`;
  titleBar.append(labelGroup, closeButton);
  const host = document.createElement('div');
  host.className = 'pane-term';
  element.append(titleBar, host);

  // Put it on the page and arrange the grid first, so the terminal is
  // measured at its final size.
  parent.append(element);
  arrangeSidePanes();

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 14,
    scrollback: 5000,
    theme: color ? { ...THEME, cursor: color } : THEME,
  });
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(host);
  fitAddon.fit(); // work out how many columns and rows fit in this pane

  // Keys -> this pane's PowerShell. Ctrl+C arrives here as the "interrupt" character.
  term.onData((data) => window.shells.write(id, data));

  // Whenever this pane changes size (window resized, panes added or closed),
  // refit the grid; a new grid size is passed on to its PowerShell.
  const resizeObserver = new ResizeObserver(() => fitAddon.fit());
  resizeObserver.observe(host);
  term.onResize(({ cols, rows }) => window.shells.resize(id, cols, rows));

  closeButton.addEventListener('click', () => closePane(id));
  // Clicking the title bar puts the cursor in this pane's terminal.
  titleBar.addEventListener('mousedown', (event) => {
    if (event.target === closeButton) return;
    event.preventDefault();
    term.focus();
  });

  panes.set(id, { id, name, element, term, resizeObserver, color });
  if (agent) window.shells.startAgent(id, agent.ticket, term.cols, term.rows);
  else window.shells.start(id, term.cols, term.rows);
  term.focus();
}

// Lays out the smaller panes in a grid: 1 fills the column, 2 stack,
// 3-4 make a 2x2, 5-6 make three rows of two. If the last row is short,
// its last pane stretches across the gap.
function arrangeSidePanes(): void {
  const side = Array.from(sideGrid.children) as HTMLElement[];
  const count = side.length;
  newPaneButton.disabled = count >= MAX_SIDE_PANES;
  if (count === 0) return; // styles.css hides the empty grid, so the Proctor fills the window

  const rows = Math.ceil(Math.sqrt(count));
  const cols = Math.ceil(count / rows);
  sideGrid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  sideGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  side.forEach((element, i) => {
    const col = (i % cols) + 1;
    element.style.gridRow = String(Math.floor(i / cols) + 1);
    element.style.gridColumn = i === count - 1 ? `${col} / -1` : String(col);
  });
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
  if (sideGrid.children.length >= MAX_SIDE_PANES) return;
  const taken = new Set(Array.from(panes.values(), (pane) => pane.name));
  let n = 2;
  while (taken.has(`Terminal ${n}`)) n++;
  createPane(nextId++, `Terminal ${n}`, sideGrid);
}

// The close button: ends the pane's PowerShell and removes the pane.
// For the Proctor, main.ts closes the whole window once its PowerShell is gone.
function closePane(id: number): void {
  window.shells.kill(id);
  if (id !== PROCTOR_ID) removePane(id);
}

function removePane(id: number): void {
  const pane = panes.get(id);
  if (!pane) return;
  pane.resizeObserver.disconnect();
  pane.term.dispose();
  pane.element.remove();
  panes.delete(id);
  arrangeSidePanes(); // the panes left behind move up and grow
  panes.get(PROCTOR_ID)?.term.focus();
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
  createPane(nextId++, agent.name, sideGrid, agent);
});

// The + button and Ctrl+Shift+T both open a new pane. The key listener
// runs in the "capture" phase, before the focused terminal sees the key,
// so Ctrl+Shift+T never reaches PowerShell. Holding the keys down opens
// only one pane.
newPaneButton.addEventListener('click', openPane);
window.addEventListener(
  'keydown',
  (event) => {
    if (event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openPane();
    }
  },
  true,
);

// Start with the Proctor, which fills the window until other panes open.
createPane(PROCTOR_ID, 'Proctor', proctorColumn);
