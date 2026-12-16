'use strict';

const fs = require('fs');

const ESC = '\x1b';

function clampByte(value) {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return Math.round(value);
}

function mix(a, b, t) {
  return [clampByte(a[0] + (b[0] - a[0]) * t), clampByte(a[1] + (b[1] - a[1]) * t), clampByte(a[2] + (b[2] - a[2]) * t)];
}

function scaleRgb(color, factor) {
  return [clampByte(color[0] * factor), clampByte(color[1] * factor), clampByte(color[2] * factor)];
}

// ---------------------------------------------------------------------------
// Реестр стилей (fg, bg, флаги) → компактный ANSI-код
// ---------------------------------------------------------------------------

const styleIds = new Map();
const styleDefs = [];

function style(fg = null, bg = null, flags = '') {
  const fgKey = fg ? fg.join(',') : '-';
  const bgKey = bg ? bg.join(',') : '-';
  const key = `${fgKey}|${bgKey}|${flags}`;
  const existing = styleIds.get(key);
  if (existing !== undefined) return existing;

  let code = `${ESC}[0m`;
  if (flags.includes('b')) code += `${ESC}[1m`;
  if (flags.includes('d')) code += `${ESC}[2m`;
  if (flags.includes('i')) code += `${ESC}[3m`;
  if (flags.includes('u')) code += `${ESC}[4m`;
  if (flags.includes('r')) code += `${ESC}[7m`;
  if (fg) code += `${ESC}[38;2;${fg[0]};${fg[1]};${fg[2]}m`;
  if (bg) code += `${ESC}[48;2;${bg[0]};${bg[1]};${bg[2]}m`;

  const id = styleDefs.length;
  styleDefs.push({ fg, bg, flags, code });
  styleIds.set(key, id);
  return id;
}

// ---------------------------------------------------------------------------
// Канва: сетка знакомест со стилями, из которой получаются ANSI-строки
// ---------------------------------------------------------------------------

class Canvas {
  constructor(width = 100, height = 30) {
    this.width = width;
    this.height = height;
    this.chars = new Array(width * height).fill(' ');
    this.styles = new Int32Array(width * height);
    this.defaultStyleId = style(null, null, '');
    this.styles.fill(this.defaultStyleId);
  }

  inBounds(x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  clear(styleId, ch = ' ') {
    this.chars.fill(ch);
    this.styles.fill(styleId);
  }

  set(x, y, ch, styleId) {
    if (!this.inBounds(x, y)) return;
    const idx = y * this.width + x;
    this.chars[idx] = ch;
    this.styles[idx] = styleId;
  }

  /** Рисует строку. Все используемые символы — одноколоночные. */
  text(x, y, str, styleId) {
    if (y < 0 || y >= this.height) return;
    const chars = Array.from(String(str));
    for (let i = 0; i < chars.length; i += 1) {
      const cx = x + i;
      if (cx < 0) continue;
      if (cx >= this.width) break;
      const idx = y * this.width + cx;
      this.chars[idx] = chars[i];
      this.styles[idx] = styleId;
    }
  }

  center(y, str, styleId, left = 0, width = this.width) {
    const length = Array.from(String(str)).length;
    const x = left + Math.floor((width - length) / 2);
    this.text(x, y, str, styleId);
  }

  right(y, xRight, str, styleId) {
    const length = Array.from(String(str)).length;
    this.text(xRight - length + 1, y, str, styleId);
  }

  fill(x, y, width, height, ch, styleId) {
    for (let yy = y; yy < y + height; yy += 1) {
      for (let xx = x; xx < x + width; xx += 1) this.set(xx, yy, ch, styleId);
    }
  }

  hline(x, y, length, ch, styleId) {
    for (let i = 0; i < length; i += 1) this.set(x + i, y, ch, styleId);
  }

  vline(x, y, length, ch, styleId) {
    for (let i = 0; i < length; i += 1) this.set(x, y + i, ch, styleId);
  }

  /**
   * Прямоугольная рамка с заливкой. type: 'round' | 'single' | 'double'.
   */
  box(x, y, width, height, borderStyleId, fillStyleId, type = 'round') {
    const glyphs = {
      round: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
      single: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' },
      double: { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║' },
    }[type];
    if (!glyphs) throw new Error(`Неизвестный тип рамки: ${type}`);
    if (width < 2 || height < 2) return;

    this.fill(x, y, width, height, ' ', fillStyleId);
    this.hline(x + 1, y, width - 2, glyphs.h, borderStyleId);
    this.hline(x + 1, y + height - 1, width - 2, glyphs.h, borderStyleId);
    this.vline(x, y + 1, height - 2, glyphs.v, borderStyleId);
    this.vline(x + width - 1, y + 1, height - 2, glyphs.v, borderStyleId);
    this.set(x, y, glyphs.tl, borderStyleId);
    this.set(x + width - 1, y, glyphs.tr, borderStyleId);
    this.set(x, y + height - 1, glyphs.bl, borderStyleId);
    this.set(x + width - 1, y + height - 1, glyphs.br, borderStyleId);
  }

  /** Затемняет всё изображение (для модальных окон поверх игры). */
  dimAll(factor) {
    const remap = new Map();
    const dimmed = (sid) => {
      const cached = remap.get(sid);
      if (cached !== undefined) return cached;
      const def = styleDefs[sid];
      const id = style(def.fg ? scaleRgb(def.fg, factor) : null, def.bg ? scaleRgb(def.bg, factor) : null, def.flags);
      remap.set(sid, id);
      return id;
    };
    for (let i = 0; i < this.styles.length; i += 1) {
      this.styles[i] = dimmed(this.styles[i]);
    }
  }

  toRows() {
    const rows = new Array(this.height);
    for (let y = 0; y < this.height; y += 1) {
      let row = '';
      let lastSid = -1;
      for (let x = 0; x < this.width; x += 1) {
        const idx = y * this.width + x;
        const sid = this.styles[idx];
        if (sid !== lastSid) {
          row += styleDefs[sid].code;
          lastSid = sid;
        }
        row += this.chars[idx];
      }
      rows[y] = row;
    }
    return rows;
  }
}

// ---------------------------------------------------------------------------
// Терминал: альтернативный экран, дифф-обновление строк, уведомление о размере
// ---------------------------------------------------------------------------

const ALT_ON = `${ESC}[?1049h`;
const ALT_OFF = `${ESC}[?1049l`;
const CURSOR_HIDE = `${ESC}[?25l`;
const CURSOR_SHOW = `${ESC}[?25h`;
const CLEAR_SCREEN = `${ESC}[2J`;
const CLEAR_LINE = `${ESC}[2K`;
const HOME = `${ESC}[H`;
const RESET = `${ESC}[0m`;
const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;

class Terminal {
  constructor(output = process.stdout) {
    this.out = output;
    this.cols = output.columns || 100;
    this.rows = output.rows || 30;
    this.prevRows = [];
    this.prevOx = -1;
    this.prevOy = -1;
    this.forceClear = true;
    this.noticeMode = false;
    this.noticeKey = '';
  }

  write(data) {
    try {
      this.out.write(data);
    } catch (error) {
      // Терминал закрылся — молча игнорируем.
    }
  }

  updateSize() {
    this.cols = this.out.columns || this.cols;
    this.rows = this.out.rows || this.rows;
  }

  enter() {
    this.write(ALT_ON + CURSOR_HIDE + CLEAR_SCREEN + HOME + `${ESC}]0;ТЕТРИС${ESC}\\`);
  }

  leave() {
    const payload = `${RESET}${CURSOR_SHOW}${ALT_OFF}`;
    try {
      if (typeof this.out.fd === 'number') fs.writeSync(this.out.fd, payload);
      else this.out.write(payload);
    } catch (error) {
      try {
        this.out.write(payload);
      } catch (inner) {
        // ignore
      }
    }
  }

  invalidate(clear = false) {
    this.prevRows = [];
    if (clear) this.forceClear = true;
  }

  render(canvas) {
    this.updateSize();
    if (this.cols < canvas.width || this.rows < canvas.height) {
      return false;
    }

    const ox = Math.floor((this.cols - canvas.width) / 2);
    const oy = Math.floor((this.rows - canvas.height) / 2);
    if (this.noticeMode || ox !== this.prevOx || oy !== this.prevOy) {
      this.prevRows = [];
      this.forceClear = true;
      this.noticeMode = false;
      this.noticeKey = '';
    }
    this.prevOx = ox;
    this.prevOy = oy;

    const rows = canvas.toRows();
    let out = SYNC_ON;
    let changed = 0;
    if (this.forceClear) out += CLEAR_SCREEN + HOME;
    for (let i = 0; i < rows.length; i += 1) {
      if (!this.forceClear && rows[i] === this.prevRows[i]) continue;
      out += `${ESC}[${oy + i + 1};${ox + 1}H${rows[i]}${RESET}`;
      changed += 1;
    }
    out += SYNC_OFF;
    this.forceClear = false;
    this.prevRows = rows;
    if (changed > 0) this.write(out);
    return true;
  }

  renderNotice(minWidth, minHeight) {
    this.updateSize();
    const cols = this.cols;
    const rows = this.rows;
    const key = `${cols}x${rows}:${minWidth}x${minHeight}`;
    if (this.noticeMode && this.noticeKey === key) return;

    const lines = [
      { text: 'TETRIS', color: '38;2;0;240;240', bold: true },
      { text: '' },
      { text: 'Увеличьте окно терминала', color: '38;2;240;240;0', bold: true },
      { text: `Нужно минимум ${minWidth} × ${minHeight} знакомест` },
      { text: `Сейчас: ${cols} × ${rows}` },
      { text: '' },
      { text: 'Растяните окно — игра продолжится.' },
    ];

    const top = Math.max(0, Math.floor((rows - lines.length) / 2));
    let out = SYNC_ON + CLEAR_SCREEN + HOME + RESET + CURSOR_HIDE;
    for (let i = 0; i < lines.length && top + i < rows; i += 1) {
      const line = lines[i];
      const raw = line.text;
      const len = Array.from(raw).length;
      const x = Math.max(0, Math.floor((cols - len) / 2));
      const codes = `${line.bold ? `${ESC}[1m` : ''}${line.color ? `${ESC}[${line.color}m` : ''}`;
      out += `${ESC}[${top + i + 1};${x + 1}H${codes}${raw}${RESET}`;
    }
    out += SYNC_OFF;
    this.write(out);
    this.noticeMode = true;
    this.noticeKey = key;
    this.prevRows = [];
    this.forceClear = true;
    this.prevOx = -1;
    this.prevOy = -1;
  }
}

module.exports = {
  ESC,
  mix,
  scaleRgb,
  style,
  Canvas,
  Terminal,
  CLEAR_LINE,
};
