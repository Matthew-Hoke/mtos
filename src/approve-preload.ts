// approve-preload.ts: the bridge for the approval window. It gives that page
// exactly two functions, as window.approval: one to receive the request it
// must show, and one to answer. Nothing else: no Node, no files, no panes.

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('approval', {
  // Run `callback` once, with the request to show.
  onShow: (callback: (info: unknown) => void) => {
    ipcRenderer.once('approval:show', (_event, info: unknown) => callback(info));
  },

  // Your answer: true for Approve, anything else is Deny.
  answer: (approved: boolean) => ipcRenderer.send('approval:answer', approved === true),
});
