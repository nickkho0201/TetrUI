'use strict';

/**
 * Генерирует assets/icon.ico (несколько PNG-кадров) для TetrUI.
 * Запуск: node tools/make-icon.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'assets', 'icon.ico');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter: none
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundRectAlpha(x, y, size, inset, radius) {
  const min = inset;
  const max = size - inset - 1;
  if (x < min || y < min || x > max || y > max) return 0;
  const r = radius;
  let cx = x;
  let cy = y;
  if (cx < min + r) cx = min + r;
  if (cx > max - r) cx = max - r;
  if (cy < min + r) cy = min + r;
  if (cy > max - r) cy = max - r;
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist <= r - 0.5) return 1;
  if (dist >= r + 0.5) return 0;
  return Math.max(0, Math.min(1, r + 0.5 - dist));
}

function makeFrame(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const bg = [11, 19, 35];
  const frame = [42, 59, 88];
  const accent = [37, 48, 78];
  const cells = [
    { col: 1, row: 0, color: [175, 0, 240] }, // T
    { col: 0, row: 1, color: [34, 211, 238] },
    { col: 1, row: 1, color: [250, 204, 21] },
    { col: 2, row: 1, color: [74, 222, 128] },
  ];
  const inset = Math.max(1, Math.round(size * 0.045));
  const radius = Math.max(2, size * 0.16);
  const pad = size * 0.17;
  const gridW = size - pad * 2;
  const cellGap = Math.max(1, Math.round(size * 0.035));
  const cellSize = (gridW - cellGap * 2) / 3;
  const gridTop = (size - (cellSize * 2 + cellGap)) / 2;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const a = roundRectAlpha(x, y, size, inset, radius);
      if (a <= 0) continue;
      let color = bg;
      // Тонкая рамка по краю и сетка-фон.
      const innerA = roundRectAlpha(x, y, size, inset + Math.max(1, Math.round(size * 0.035)), radius * 0.8);
      if (innerA < 1) color = frame;
      else {
        const bgA = roundRectAlpha(x, y, size, inset + Math.max(1, Math.round(size * 0.035)) + 1, radius * 0.75);
        if (bgA < 1) color = accent;
        else color = bg;
      }

      // Клетки T-фигуры.
      for (const cell of cells) {
        const left = pad + cell.col * (cellSize + cellGap);
        const top = gridTop + cell.row * (cellSize + cellGap);
        if (x >= left && x < left + cellSize && y >= top && y < top + cellSize) {
          const lx = (x - left) / cellSize;
          const ly = (y - top) / cellSize;
          const edge = Math.min(lx, ly, 1 - lx, 1 - ly);
          if (edge < 0.07) color = [7, 13, 26];
          else color = cell.color;
          break;
        }
      }

      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, size, rgba);
}

function makeIco(sizes) {
  const frames = sizes.map((size) => ({ size, png: makeFrame(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...frames.map((f) => f.png)]);
}

const ico = makeIco([16, 32, 48, 64, 128, 256]);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, ico);
process.stdout.write(`Generated ${path.relative(ROOT, OUT)} (${ico.length} bytes)\n`);
