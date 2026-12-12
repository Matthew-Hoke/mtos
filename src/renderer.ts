// renderer.ts: runs inside the window. It builds the panes: the Proctor on
// the left, and up to six smaller panes in a grid on the right. Each pane is
// an xterm.js terminal wired to its own process through window.shells: a
// PowerShell, or Claude Code for a sub-agent you approved.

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
}

// The eight functions preload.ts hands to the page.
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
  };
}

interface Pane {
  id: number;
  name: string;
  element: HTMLElement; // the whole pane: title bar + terminal
  term: InstanceType<typeof Terminal>;
  resizeObserver: ResizeObserver;
}

const PROCTOR_ID = 1; // main.ts uses the same number
const MAX_SIDE_PANES = 6; // past this the panes get too small to read

const proctorColumn = document.getElementById('proctor-column')!;
const sideGrid = document.getElementById('side-grid')!;
const newPaneButton = document.getElementById('new-pane') as HTMLButtonElement;

const panes = new Map<number, Pane>(); // pane number -> pane
let nextId = PROCTOR_ID + 1; // pane numbers are never reused

function createPane(id: number, name: string, parent: HTMLElement, agent?: ApprovedAgent): void {
  // Build the pane: a title bar (name, sub-agent tag, close button) above the terminal.
  const element = document.createElement('section');
  element.className = id === PROCTOR_ID ? 'pane proctor' : agent ? 'pane agent' : 'pane';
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
    tag.textContent = agent.readOnly ? 'sub-agent · read-only' : 'sub-agent';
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
    theme: { background: '#1e1e1e', foreground: '#cccccc' },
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

  panes.set(id, { id, name, element, term, resizeObserver });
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

// A smaller pane whose process ended by itself (you typed `exit`, or a
// sub-agent's Claude Code quit) closes.
window.shells.onExit((id) => {
  if (id !== PROCTOR_ID) removePane(id);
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
