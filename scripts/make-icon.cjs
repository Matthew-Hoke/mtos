// make-icon.cjs: draws assets/icon.svg into the icons Windows needs, which
// can't be SVGs:
//   assets/icon.png  256x256, the window and taskbar icon
//   assets/icon.ico  16 to 256 pixels in one file, for the shortcut and the
//                    window's title bar. Sizes up to 32 are drawn from
//                    icon-small.svg, which stays sharp when tiny.
// Run from the project folder:  node_modules\.bin\electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const assets = path.join(__dirname, '..', 'assets');
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SMALL = 32; // and below: icon-small.svg

// Draws the SVG at one size and returns the PNG's bytes.
async function draw(win, svg, size) {
  const png = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${size};
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, ${size}, ${size});
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('could not draw icon.svg'));
    img.src = 'data:image/svg+xml;base64,${svg.toString('base64')}';
  })`);
  return Buffer.from(png.split(',')[1], 'base64');
}

// An .ico file is a small table of contents followed by the images; Windows
// (Vista and later) accepts PNG images inside it at every size.
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const entry = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, entry); // width (0 means 256)
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1); // height
    header.writeUInt8(0, entry + 2); // no palette
    header.writeUInt8(0, entry + 3); // reserved
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(assets, 'icon.svg'));
  const smallSvg = fs.readFileSync(path.join(assets, 'icon-small.svg'));
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL('data:text/html,<meta charset="utf-8">');

  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await draw(win, size <= SMALL ? smallSvg : svg, size) });
  fs.writeFileSync(path.join(assets, 'icon.png'), images.find((image) => image.size === 256).png);
  fs.writeFileSync(path.join(assets, 'icon.ico'), ico(images));
  console.log(`wrote assets/icon.png and assets/icon.ico (${ICO_SIZES.join(', ')} px)`);
  app.quit();
});
