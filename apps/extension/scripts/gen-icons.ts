/**
 * 从 icons/icon-source.png 重新生成 MV3 manifest 需要的三个
 * 方形 PNG 图标。自动检测非透明内容框、裁掉透明留白，并把主体以最大
 * 等比缩放（不拉伸）居中到方形透明画布上。用 `rsvg-convert`（librsvg）
 * 光栅化，该命令必须在 PATH 上。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const iconsDir = path.join(__dirname, '..', 'extension', 'icons');
const source = path.join(iconsDir, 'icon-source.png');

if (!fs.existsSync(source)) {
  console.error('[icon] missing source: ' + source);
  process.exit(1);
}

const buf = fs.readFileSync(source);

/** 解码 PNG（8-bit、非隔行）并返回非透明内容框。 */
function contentBox(png) {
  let pos = 8;
  const idat = [];
  let w, h, ct, bd, il;
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const typ = png.toString('ascii', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (typ === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bd = data[8]; ct = data[9]; il = data[12];
    } else if (typ === 'IDAT') {
      idat.push(data);
    } else if (typ === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  if (!bpp || bd !== 8 || il !== 0) return { x: 0, y: 0, w, h }; // fallback: whole image

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const rows = [];
  let p = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[p++];
    const cur = Buffer.from(raw.subarray(p, p + stride)); p += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = cur[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += (pa <= pb && pa <= pc) ? a : ((pb <= pc) ? b : c);
      }
      cur[i] = v & 255;
    }
    rows.push(cur);
    prev = cur;
  }

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < w; x++) {
      const i = x * bpp;
      const alpha = bpp === 4 ? row[i + 3] : (bpp === 2 ? row[i + 1] : 255);
      if (alpha >= 16) { // non-transparent pixel
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? { x: 0, y: 0, w, h } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const box = contentBox(buf);
// 留一点呼吸空间，让主体永不贴到图标边缘。
const PAD = 0.04;
const side = Math.max(box.w, box.h);
const usable = side * (1 - 2 * PAD);
const scale = Math.min(usable / box.w, usable / box.h);
const dw = box.w * scale;
const dh = box.h * scale;
const dx = (side - dw) / 2;
const dy = (side - dh) / 2;
const srcW = buf.readUInt32BE(16);
const srcH = buf.readUInt32BE(20);
const dataUri = 'data:image/png;base64,' + buf.toString('base64');

const svg =
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
  `viewBox="0 0 ${side} ${side}" width="${side}" height="${side}">` +
  `<svg x="${dx}" y="${dy}" width="${dw}" height="${dh}" ` +
  `viewBox="${box.x} ${box.y} ${box.w} ${box.h}" preserveAspectRatio="none">` +
  `<image x="0" y="0" width="${srcW}" height="${srcH}" xlink:href="${dataUri}"/>` +
  `</svg></svg>`;

process.stdout.write(`[icon] source ${srcW}x${srcH}, content box x=${box.x} y=${box.y} w=${box.w} h=${box.h}\n`);

const tmpSvg = path.join(iconsDir, '.icon-gen.svg');
fs.writeFileSync(tmpSvg, svg);

try {
  for (const size of [16, 48, 128]) {
    const out = path.join(iconsDir, `icon${size}.png`);
    const r = spawnSync('rsvg-convert',
      ['-w', String(size), '-h', String(size), tmpSvg, '-o', out],
      { stdio: 'inherit' });
    if (r.error || r.status !== 0) {
      console.error('[icon] rsvg-convert failed. Install librsvg and ensure rsvg-convert is on PATH.');
      process.exit(1);
    }
    process.stdout.write(`[icon] ${out} (${fs.statSync(out).size} bytes)\n`);
  }
} finally {
  fs.rmSync(tmpSvg, { force: true });
}
