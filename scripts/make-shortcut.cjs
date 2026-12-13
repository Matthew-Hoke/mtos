// make-shortcut.cjs: makes an "mtos" shortcut that opens the app, with the
// mtos icon. It starts Electron on this folder directly: no console window,
// no npm, no VS Code. Electron then runs launch.cjs, which rebuilds the code
// first if anything in src/ changed since the last build.
// Run from the project folder:  node_modules\.bin\electron scripts/make-shortcut.cjs <folder to put it in>
const { app, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const project = path.resolve(__dirname, '..');
const APP_ID = 'mtos.agent-terminal'; // the same ID main.ts gives the app, so Windows groups them

app.whenReady().then(() => {
  const folder = process.argv[2]; // electron.exe, this script, then the folder
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
    console.error('usage: node_modules\.bin\electron scripts/make-shortcut.cjs <existing folder>');
    app.exit(1);
    return;
  }
  const link = path.join(path.resolve(folder), 'mtos.lnk');
  const options = {
    target: process.execPath, // node_modules\electron\dist\electron.exe
    args: `"${project}"`,
    cwd: project,
    description: 'mtos: agent terminal',
    icon: path.join(project, 'assets', 'icon.ico'),
    iconIndex: 0,
    appUserModelId: APP_ID,
  };
  const ok = shell.writeShortcutLink(link, fs.existsSync(link) ? 'replace' : 'create', options);
  if (!ok) {
    console.error('could not write ' + link);
    app.exit(1);
    return;
  }
  const back = shell.readShortcutLink(link);
  console.log('wrote ' + link);
  console.log(JSON.stringify(back, null, 2));
  app.quit();
});
