// approve.ts: runs inside the approval window (see approval.ts). It fills in
// the request, always as plain text (textContent), never as HTML, so the task
// shows exactly the characters the sub-agent gets. Then it keeps Approve
// locked until every part of the request has been on screen.

// What approve-preload.ts hands this page.
interface Window {
  approval: {
    onShow(callback: (info: ApprovalShown) => void): void;
    answer(approved: boolean): void;
  };
}

interface ApprovalShown {
  name: string;
  worksIn: string;
  readOnly: boolean;
  edits: string[];
  editsAsk: string[];
  resumes: string | null;
  model: string | null;
  check: string | null;
  task: string;
}

// Everything lives inside this block, so none of it is shared with renderer.ts.
{
  const byId = (id: string): HTMLElement => document.getElementById(id)!;
  const approveButton = byId('approve') as HTMLButtonElement;
  const denyButton = byId('deny') as HTMLButtonElement;
  const hint = byId('hint');
  const boxes = [...document.querySelectorAll<HTMLElement>('.scroll')];
  const seen = new Set<HTMLElement>(); // boxes that have been scrolled to their end

  let answered = false;
  const answer = (approved: boolean): void => {
    if (answered) return;
    answered = true;
    approveButton.disabled = true;
    denyButton.disabled = true;
    window.approval.answer(approved);
  };

  // Approve unlocks once each box has shown its last line: either it fits, or
  // you scrolled to its end. Once seen, a box stays seen.
  const update = (): void => {
    for (const box of boxes) {
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) seen.add(box);
    }
    const unseen = boxes.filter((box) => !seen.has(box));
    if (answered) return;
    approveButton.disabled = unseen.length > 0;
    hint.textContent = unseen.length === 0 ? ''
      : unseen.some((box) => box.id === 'where')
        ? 'Scroll to the end of the paths and of the task to enable Approve.'
        : 'Scroll to the end of the task to enable Approve.';
  };
  for (const box of boxes) box.addEventListener('scroll', update);
  window.addEventListener('resize', update);

  approveButton.addEventListener('click', () => {
    if (!approveButton.disabled) answer(true);
  });
  denyButton.addEventListener('click', () => answer(false));

  // Esc means Deny. So does Enter, unless you have moved to Approve yourself
  // (with Tab), so nothing is approved by pressing Enter out of habit.
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      answer(false);
    } else if (event.key === 'Enter' && document.activeElement !== approveButton) {
      event.preventDefault();
      answer(false);
    }
  });

  // Words of the window's own, set apart from the request's values.
  const plain = (text: string): HTMLElement => {
    const span = document.createElement('span');
    span.className = 'plain';
    span.textContent = text;
    return span;
  };

  window.approval.onShow((info) => {
    byId('title').textContent = info.resumes
      ? `The Proctor wants to reopen a sub-agent: ${info.name}`
      : `The Proctor wants to start a sub-agent: ${info.name}`;
    if (info.resumes) {
      byId('resumes-label').hidden = false;
      const resumes = byId('resumes');
      resumes.hidden = false;
      resumes.textContent = info.resumes;
      resumes.append(plain(': its conversation continues, and the task below is its next message. Where it works, what it edits and its model are the same as before.'));
    }
    const worksIn = byId('works-in');
    worksIn.textContent = info.worksIn;
    if (info.worksIn === '.') worksIn.append(plain(' (the project folder itself)'));
    const edits = byId('edits');
    if (info.readOnly) {
      const none = document.createElement('p');
      none.textContent = 'Nothing.';
      const readOnly = document.createElement('p');
      readOnly.className = 'readonly';
      readOnly.textContent = 'Read-only: it can only read and search files in its folder. No editing, no shell commands, no MCP tools, no web.';
      edits.append(none, readOnly);
    } else {
      const list = document.createElement('ul');
      for (const p of info.edits) {
        const item = document.createElement('li');
        item.textContent = p;
        list.append(item);
      }
      const how = document.createElement('p');
      how.className = 'how';
      how.textContent = info.editsAsk.length === info.edits.length
        ? 'Edits to these still ask you each time: their paths have characters Claude Code would read as a pattern.'
        : 'Edits to these go through without asking you. Every command still asks.';
      edits.append(list, how);
      if (info.editsAsk.length > 0 && info.editsAsk.length < info.edits.length) {
        const ask = document.createElement('p');
        ask.className = 'how';
        ask.textContent = `Except ${info.editsAsk.join(', ')}: ${info.editsAsk.length === 1 ? 'its path has' : 'their paths have'} characters Claude Code would read as a pattern, so edits there still ask.`;
        edits.append(ask);
      }
    }
    byId('note').textContent = info.readOnly
      ? 'It opens in a new pane running Claude Code, which can only read and search files in its folder.'
      : 'It opens in a new pane running Claude Code. Edits inside the paths above go through without asking; every command, and any other edit, asks you first.';
    const check = byId('check');
    if (info.check) {
      const command = document.createElement('code');
      command.textContent = info.check;
      check.append(command, plain(' must succeed for it to pass. It runs from the project folder after Claude Code exits.'));
    } else {
      check.append(plain('None: it passes when Claude Code exits normally.'));
    }
    if (info.model) byId('model').textContent = info.model;
    else byId('model').append(plain("Claude Code's default"));

    byId('task').textContent = info.task;
    const characters = [...info.task].length;
    const lines = info.task.split(/\r\n|\r|\n/).length;
    byId('task-size').textContent =
      `(${characters.toLocaleString('en-US')} character${characters === 1 ? '' : 's'}, ${lines} line${lines === 1 ? '' : 's'})`;

    update();
    denyButton.focus();
    document.body.dataset.ready = 'yes';
  });
}
