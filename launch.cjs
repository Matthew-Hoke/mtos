// launch.cjs: the first file Electron runs (package.json's "main"). The
// desktop shortcut starts mtos with plain Electron, without VS Code or npm,
// so nothing else would build the code first. This file does that: if any
// .ts file in src/ is newer than its built copy in dist/, it runs the
// TypeScript compiler (already in node_modules) once, then starts the app
// (dist/main.js). If the build fails, it says why, and offers to start the
// last build instead.

const { app, dialog } = require('electron');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const src = path.join(root, 'src');
const dist = path.join(root, 'dist');
const tsc = path.join(root, 'node_modules', '@typescript', 'typescript-win32-x64', 'lib', 'tsc.exe');

// True if a .ts file has no built .js yet, or was changed after it was built.
function needsBuild() {
  for (const file of fs.readdirSync(src)) {
    if (!file.endsWith('.ts')) continue;
    const built = path.join(dist, file.replace(/\.ts$/, '.js'));
    if (!fs.existsSync(built) || fs.statSync(path.join(src, file)).mtimeMs > fs.statSync(built).mtimeMs) return true;
  }
  return false;
}

function build() {
  if (!fs.existsSync(tsc)) return { ok: false, output: `The TypeScript compiler was not found at ${tsc}. Run npm install in ${root}.` };
  const result = spawnSync(tsc, ['-p', root], { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 120000 });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim() || (result.error ? result.error.message : '');
  return { ok: result.status === 0, output };
}

const start = () => require(path.join(dist, 'main.js'));

const result = needsBuild() ? build() : { ok: true };
if (result.ok) {
  start();
} else {
  app.whenReady().then(() => {
    const canStartOld = fs.existsSync(path.join(dist, 'main.js'));
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'mtos',
      message: 'mtos could not be rebuilt',
      detail: `${result.output.split(/\r?\n/).slice(0, 20).join('\n')}\n\nThe code in src/ has changed since it was last built, and building it failed.`,
      buttons: canStartOld ? ['Quit', 'Start the last build'] : ['Quit'],
      defaultId: 0,
      noLink: true,
    });
    if (choice === 1) start();
    else app.quit();
  });
}
