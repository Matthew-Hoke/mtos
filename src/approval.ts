// approval.ts: the window that asks you to approve a sub-agent.
//
// It replaces Windows' standard message box, which showed the task first and
// grew with it: a long task could push "Works in", "Will edit" and even the
// buttons off the screen. This window always shows, top to bottom: the name,
// where it works, what it will edit, its check, the model, and then the task, exactly
// as the sub-agent will get it, in a box that scrolls. Approve unlocks only
// once every part has been on screen, so nothing can be approved unseen.
// Enter, Esc and closing the window all mean Deny.
//
// The page (approve.html + approve.ts) gets the request through its own small
// bridge (approve-preload.ts) and can only answer yes or no. Only an answer
// from this window counts.

import * as path from 'node:path';
import { BrowserWindow, dialog, ipcMain, type IpcMainEvent } from 'electron';

// What the window shows. Every field is shown as plain text, never as HTML.
export interface ApprovalInfo {
  name: string;
  worksIn: string; // the folder, relative to the project
  readOnly: boolean;
  edits: string[]; // the paths it will edit, relative to the project
  editsAsk: string[]; // of those, the ones whose edits still ask (no rule could be written)
  resumes: string | null; // a reopen: the earlier request whose conversation continues
  model: string | null;
  check: string | null; // the command that must succeed for it to pass
  task: string; // exactly what the sub-agent gets
}

export function askInWindow(parent: BrowserWindow, info: ApprovalInfo): Promise<boolean> {
  return new Promise((resolve) => {
    const approval = new BrowserWindow({
      parent,
      modal: true, // the main window waits until you answer
      width: 680,
      height: 640,
      minWidth: 480,
      minHeight: 420,
      title: 'Approve a sub-agent?',
      icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
      backgroundColor: '#0a0a0a',
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false, // shown once the request is on the page
      webPreferences: {
        preload: path.join(__dirname, 'approve-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // Pinned mtos stays above everything, so its approval window must too.
    if (parent.isAlwaysOnTop()) approval.setAlwaysOnTop(true, 'screen-saver');
    const contents = approval.webContents;

    let done = false;
    const finish = (approved: boolean): void => {
      if (done) return;
      done = true;
      ipcMain.removeListener('approval:answer', onAnswer);
      parent.removeListener('closed', onParentClosed);
      if (!approval.isDestroyed()) approval.destroy();
      resolve(approved);
    };
    // Only this window's own buttons count, and only a real true approves.
    const onAnswer = (event: IpcMainEvent, approved: unknown): void => {
      if (event.sender === contents) finish(approved === true);
    };
    const onParentClosed = (): void => finish(false);

    ipcMain.on('approval:answer', onAnswer);
    approval.on('closed', () => finish(false)); // closing it is Deny
    parent.once('closed', onParentClosed);
    contents.once('did-finish-load', () => {
      contents.send('approval:show', info);
      approval.show();
    });
    approval.loadFile(path.join(__dirname, '..', 'src', 'approve.html'));
  });
}

// Tells you that a sub-agent you approved did not start, and why. It doesn't
// wait for you: the app carries on, and the Proctor reads the same reason in
// its result file.
export function tellNotStarted(parent: BrowserWindow | null, name: string, reason: string): void {
  if (!parent || parent.isDestroyed()) return;
  void dialog.showMessageBox(parent, {
    type: 'warning',
    title: 'Sub-agent not started',
    message: `The sub-agent "${name}" was not started`,
    detail: `After the checks, ${reason}. Nothing was run. The Proctor gets the same reason in its result file.`,
    buttons: ['OK'],
    noLink: true,
  });
}
