'use strict';

const { style, mix } = require('./tui');
const { version: APP_VERSION } = require('../package.json');
const storage = require('./storage');
const {
  COLS,
  ROWS,
  CLASSIC_TARGET,
  DIFFICULTIES,
  DIFFICULTY_ORDER,
  MODES,
  PIECE_COLORS,
  SHAPES,
} = require('./tetris');

// ---------------------------------------------------------------------------
// Палитра
// ---------------------------------------------------------------------------

const P = {
  bg: [6, 10, 19],
  panel: [11, 19, 35],
  panelHi: [16, 28, 50],
  border: [42, 59, 88],
  borderHi: [96, 122, 162],
  headerLine: [25, 40, 66],
  text: [226, 232, 240],
  muted: [140, 156, 184],
  dim: [86, 103, 131],
  accent: [250, 204, 21],
  cyan: [34, 211, 238],
  blue: [56, 189, 248],
  green: [74, 222, 128],
  red: [251, 113, 133],
  orange: [251, 146, 60],
  purple: [167, 139, 250],
  white: [248, 250, 252],
  boardBg: [7, 13, 26],
  boardBorder: [86, 110, 148],
  gridDot: [31, 46, 74],
  gold: [250, 204, 21],
};

const DIFF_COLORS = {
  easy: P.green,
  normal: P.blue,
  hard: P.red,
};

const MODE_COLORS = {
  classic: P.gold,
  endless: P.purple,
};

const DIFFICULTY_META = {
  easy: {
    subtitle: 'Спокойная игра',
    lines: ['Фигуры падают медленно,', 'больше времени на ходы.'],
  },
  normal: {
    subtitle: 'Золотая середина',
    lines: ['Классический темп', 'и сбалансированный рост.'],
  },
  hard: {
    subtitle: 'Испытание скоростью',
    lines: ['Быстрое падение и малое', 'время на фиксацию.'],
  },
};

const TRACK_MENU_TITLE = 'ЛЕДЯНОЙ РАССВЕТ';
const TRACK_GAME_TITLE = 'КОРОБЕЙНИКИ';

const WIDTH = 100;
const HEIGHT = 30;
const COUNTDOWN_STEP_MS = 450;
const START_FLASH_MS = 550;
const TOAST_MS = 1700;

// ---------------------------------------------------------------------------
// Вспомогательные функции
// ---------------------------------------------------------------------------

function vw(text) {
  return Array.from(String(text)).length;
}

function fmtInt(n) {
  return String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function fmtTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function fmtLock(ms) {
  return `${(ms / 1000).toFixed(2).replace('.', ',')} с`;
}

function pct(v) {
  return String(v).padStart(2, '0');
}

function segmentsWidth(segments) {
  return segments.reduce((sum, [text]) => sum + vw(text), 0);
}

function drawSegments(c, x, y, segments) {
  let cx = x;
  for (const [text, sid] of segments) {
    c.text(cx, y, text, sid);
    cx += vw(text);
  }
  return cx;
}

function centerSegments(c, y, segments, left = 0, width = WIDTH) {
  const total = segmentsWidth(segments);
  drawSegments(c, left + Math.floor((width - total) / 2), y, segments);
}

function rightSegments(c, xRight, y, segments) {
  drawSegments(c, xRight - segmentsWidth(segments) + 1, y, segments);
}

function truncate(text, maxWidth) {
  const chars = Array.from(String(text));
  if (chars.length <= maxWidth) return chars.join('');
  return `${chars.slice(0, Math.max(0, maxWidth - 1)).join('')}…`;
}

// ---------------------------------------------------------------------------
// Логотип
// ---------------------------------------------------------------------------

const LOGO_ROWS = [
  ['████████', '   ██   ', '   ██   ', '   ██   ', '   ██   '],
  ['███████', '██     ', '█████  ', '██     ', '███████'],
  ['████████', '   ██   ', '   ██   ', '   ██   ', '   ██   '],
  ['██████  ', '██   ██ ', '██████  ', '██  ██  ', '██   ██ '],
  ['██', '██', '██', '██', '██'],
  ['███████', '██     ', '███████', '     ██', '███████'],
];

const LOGO_COLORS = [P.cyan, P.gold, P.purple, P.green, P.red, P.orange];
const LOGO_GAP = 2;

function logoWidth() {
  let width = 0;
  for (let i = 0; i < LOGO_ROWS.length; i += 1) width += LOGO_ROWS[i][0].length;
  width += LOGO_GAP * (LOGO_ROWS.length - 1);
  return width;
}

function drawLogo(c, top = 1) {
  const total = logoWidth();
  let x = Math.floor((WIDTH - total) / 2);
  for (let i = 0; i < LOGO_ROWS.length; i += 1) {
    const glyph = LOGO_ROWS[i];
    const color = LOGO_COLORS[i];
    const sid = style(color, P.bg, 'b');
    for (let row = 0; row < 5; row += 1) {
      c.text(x, top + row, glyph[row], sid);
    }
    x += glyph[0].length + LOGO_GAP;
  }
}

function drawTagline(c, y) {
  centerSegments(c, y, [
    ['★  ', style(P.gold, P.bg, 'b')],
    ['КЛАССИЧЕСКАЯ ГОЛОВОЛОМКА В ТЕРМИНАЛЕ', style(P.muted, P.bg, 'b')],
    ['  ★', style(P.gold, P.bg, 'b')],
  ]);
}

function drawMiniLogo(c, x, y) {
  const letters = [
    ['T', P.cyan],
    ['E', P.gold],
    ['T', P.purple],
    ['R', P.green],
    ['I', P.red],
    ['S', P.orange],
  ];
  letters.forEach(([ch, color], i) => {
    c.text(x + i * 2, y, ch, style(color, P.bg, 'b'));
  });
}

function drawTitle(c, y, text, color = P.text) {
  centerSegments(c, y, [['◆  ', style(P.gold, P.bg, 'b')], [text, style(color, P.bg, 'b')], ['  ◆', style(P.gold, P.bg, 'b')]]);
}

function drawFooter(c, y, text) {
  c.center(y, text, style(P.dim, P.bg), 0, WIDTH);
}

function drawPanel(c, x, y, w, h, { border = P.border, fill = P.panel, type = 'round' } = {}) {
  c.box(x, y, w, h, style(border, fill, ''), style(P.text, fill, ''), type);
}

function drawHr(c, x, y, width, fill, color = P.border) {
  c.hline(x, y, width, '─', style(color, fill));
}

// ---------------------------------------------------------------------------
// Крупные цифры
// ---------------------------------------------------------------------------

const DIGITS_3X5 = {
  0: ['###', '# #', '# #', '# #', '###'],
  1: [' # ', '## ', ' # ', ' # ', '###'],
  2: ['###', '  #', '###', '#  ', '###'],
  3: ['###', '  #', '###', '  #', '###'],
  4: ['# #', '# #', '###', '  #', '  #'],
  5: ['###', '#  ', '###', '  #', '###'],
  6: ['###', '#  ', '###', '# #', '###'],
  7: ['###', '  #', '  #', ' # ', ' # '],
  8: ['###', '# #', '###', '# #', '###'],
  9: ['###', '# #', '###', '  #', '###'],
};

/** Рисует число 3×5-пиксельным шрифтом (ведущие нули до 6 цифр — аркадный стиль). */
function drawBigNumber(c, value, left, areaWidth, topY, sid) {
  let text = String(Math.max(0, Math.floor(Number(value) || 0)));
  if (text.length > 7) {
    c.center(topY + 2, fmtInt(value), sid, left, areaWidth);
    return;
  }
  if (text.length <= 6) text = text.padStart(6, '0');
  const gap = text.length <= 6 ? 1 : 0;
  const total = text.length * 3 + gap * (text.length - 1);
  let x = left + Math.floor((areaWidth - total) / 2);
  for (const ch of text) {
    const glyph = DIGITS_3X5[ch];
    for (let row = 0; row < 5; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        if (glyph[row][col] === '#') c.set(x + col, topY + row, '█', sid);
      }
    }
    x += 3 + gap;
  }
}

const COUNTDOWN_GLYPHS = {
  1: ['  #  ', ' ##  ', '  #  ', '  #  ', ' ### '],
  2: ['#### ', '   # ', '#### ', '#    ', '#####'],
  3: ['#### ', '   # ', ' ### ', '   # ', '#### '],
};

function drawCountdownDigit(c, digit, centerX, topY, sid) {
  const glyph = COUNTDOWN_GLYPHS[String(digit)] || COUNTDOWN_GLYPHS[1];
  const scaleX = 2;
  const width = 5 * scaleX;
  const startX = centerX - Math.floor(width / 2);
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      if (glyph[row][col] !== '#') continue;
      for (let k = 0; k < scaleX; k += 1) c.set(startX + col * scaleX + k, topY + row, '█', sid);
    }
  }
}

// ---------------------------------------------------------------------------
// Экран главного меню
// ---------------------------------------------------------------------------

function equalizerSegments(app, width = 8) {
  const glyphs = '▁▂▃▄▅▆▇█';
  if (!app.settings.music) {
    return [['·'.repeat(width), style(P.dim, P.panel, 'b')]];
  }
  const t = (app.now || 0) / 1000;
  let text = '';
  for (let i = 0; i < width; i += 1) {
    const wave = (Math.sin(t * 5.3 + i * 1.63) + Math.sin(t * 2.2 + i * 0.71) + 2) / 4;
    const level = Math.max(0, Math.min(0.999, wave + 0.07 * Math.sin(t * 11 + i)));
    text += glyphs[Math.floor(level * glyphs.length)];
  }
  return [[text, style(P.cyan, P.panel, 'b')]];
}

const MENU_ITEMS = [
  {
    label: 'ИГРАТЬ',
    description: ['Классика до 1000 очков или', 'бесконечный марафон — выбирайте!'],
  },
  {
    label: 'СЛОЖНОСТЬ',
    description: ['Лёгкий, Нормальный или Сложный:', 'темп, ускорение и фиксация.'],
  },
  {
    label: 'РЕКОРДЫ',
    description: ['Лучшие результаты по режимам', 'и уровням сложности.'],
  },
  {
    label: 'МУЛЬТИПЛЕЕР',
    description: ['Сетевая игра по локальной сети:', 'создайте лобби или подключитесь.'],
  },
  {
    label: 'НАСТРОЙКИ',
    description: ['Музыка, звуковые эффекты,', 'громкость, призрак и сетка поля.'],
  },
  {
    label: 'ВЫХОД',
    description: ['Выйти из игры и вернуться', 'в терминал.'],
  },
];

function renderMenu(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTagline(c, 6);

  const settings = app.settings;
  const diff = settings.difficulty;
  const cfg = DIFFICULTIES[diff];
  const diffColor = DIFF_COLORS[diff];

  // Левая панель — пункты меню.
  const lx = 7;
  const lw = 44;
  const ly = 8;
  const lh = 17;
  drawPanel(c, lx, ly, lw, lh);
  const barX = lx + 2;
  const barW = lw - 4;
  const rows = [10, 12, 14, 16, 18, 20];

  MENU_ITEMS.forEach((item, index) => {
    const y = rows[index];
    const selected = index === app.menuIndex;
    let value = '';
    let valueColor = P.muted;
    if (index === 1) {
      value = cfg.name;
      valueColor = diffColor;
    }

    if (selected) {
      const selSid = style(P.bg, P.accent, 'b');
      c.fill(barX, y, barW, 1, ' ', selSid);
      c.set(barX, y, '▸', selSid);
      c.text(barX + 2, y, item.label, selSid);
      if (value) c.right(y, barX + barW - 1, value, selSid);
    } else {
      c.set(barX, y, ' ', style(P.text, P.panel));
      c.text(barX + 2, y, item.label, style(P.text, P.panel, 'b'));
      if (value) c.right(y, barX + barW - 1, value, style(valueColor, P.panel, 'b'));
    }
  });

  drawHr(c, barX, 21, barW, P.panel, P.headerLine);
  const item = MENU_ITEMS[app.menuIndex] || MENU_ITEMS[0];
  c.text(barX + 1, 22, truncate(item.description[0], barW - 2), style(P.muted, P.panel));
  c.text(barX + 1, 23, truncate(item.description[1], barW - 2), style(P.muted, P.panel));

  // Правая панель — профиль и «сейчас играет».
  const rx = 54;
  const rw = 39;
  const ry = 8;
  const rh = 17;
  drawPanel(c, rx, ry, rw, rh);
  const rx0 = rx + 3;
  const rxRight = rx + rw - 4;

  c.text(rx0, 9, '★  ВАШ ПРОФИЛЬ', style(P.gold, P.panel, 'b'));
  drawHr(c, rx0, 10, rxRight - rx0 + 1, P.panel, P.headerLine);

  c.text(rx0, 11, 'Сложность', style(P.muted, P.panel));
  c.right(11, rxRight, cfg.name, style(diffColor, P.panel, 'b'));

  const bestClassic = app.scores[diff] && app.scores[diff].classic;
  const bestEndless = app.scores[diff] && app.scores[diff].endless;
  c.text(rx0, 12, 'Классика', style(P.muted, P.panel));
  c.right(12, rxRight, bestClassic ? fmtInt(bestClassic.score) : '—', style(bestClassic ? P.text : P.dim, P.panel, bestClassic ? 'b' : ''));
  c.text(rx0, 13, 'Бесконечный', style(P.muted, P.panel));
  c.right(13, rxRight, bestEndless ? fmtInt(bestEndless.score) : '—', style(bestEndless ? P.text : P.dim, P.panel, bestEndless ? 'b' : ''));

  drawHr(c, rx0, 15, rxRight - rx0 + 1, P.panel, P.headerLine);

  c.text(rx0, 16, `♪ ${TRACK_MENU_TITLE}`, style(P.cyan, P.panel, 'b'));
  c.text(rx0, 17, '  8-бит саундтрек', style(P.dim, P.panel));
  drawSegments(c, rxRight - 7, 17, equalizerSegments(app, 8));

  const musicText = settings.music ? 'вкл' : 'выкл';
  const sfxText = settings.sfx ? 'вкл' : 'выкл';
  c.text(rx0, 18, `  музыка: ${musicText} · звук: ${sfxText}`, style(P.muted, P.panel));
  c.text(rx0, 19, `  громкость: ${settings.volume}%`, style(P.dim, P.panel));

  drawHr(c, rx0, 21, rxRight - rx0 + 1, P.panel, P.headerLine);
  c.text(rx0, 22, truncate('Совет: 4 линии сразу — это ТЕТРИС', rxRight - rx0 + 1), style(P.muted, P.panel));

  drawFooter(c, 26, '↑ ↓  выбор      ENTER  подтвердить      ← →  сменить сложность');
  drawFooter(c, 28, `TETRIS TUI · 8-бит · v${APP_VERSION}`);
}

// ---------------------------------------------------------------------------
// Экран выбора сложности
// ---------------------------------------------------------------------------

function drawPips(c, centerX, y, total, filled, fillSid, emptySid) {
  const start = centerX - Math.floor(total / 2);
  for (let i = 0; i < total; i += 1) {
    c.set(start + i, y, i < filled ? '█' : '░', i < filled ? fillSid : emptySid);
  }
}

function renderDifficulty(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'УРОВЕНЬ СЛОЖНОСТИ');

  const xs = [5, 36, 67];
  const cardW = 28;
  const top = 9;
  const cardH = 15;

  DIFFICULTY_ORDER.forEach((key, index) => {
    const cfg = DIFFICULTIES[key];
    const meta = DIFFICULTY_META[key];
    const x = xs[index];
    const color = DIFF_COLORS[key];
    const cursor = index === app.difficultyIndex;
    const current = key === app.settings.difficulty;

    const fill = cursor ? P.panelHi : P.panel;
    const border = cursor ? P.accent : current ? mix(color, P.border, 0.45) : P.border;
    drawPanel(c, x, top, cardW, cardH, { border, fill });

    const cx = x + cardW / 2;
    c.center(10, cfg.upper, style(color, fill, 'b'), x, cardW);
    c.center(11, meta.subtitle, style(P.muted, fill), x, cardW);

    // Индикатор скорости.
    const pipsLabel = 'СКОРОСТЬ';
    c.text(Math.round(cx - vw(pipsLabel) / 2), 13, pipsLabel, style(P.dim, fill, 'b'));
    drawPips(c, Math.round(cx), 14, 12, cfg.speedPips, style(color, fill, 'b'), style(P.border, fill));

    const labelSid = style(P.muted, fill);
    const valueSid = style(P.text, fill, 'b');
    const left = x + 3;
    const right = x + cardW - 4;
    const rows = [
      ['Падение', `${cfg.gravityMs} мс`],
      ['Уровень', `кажд. ${cfg.linesPerLevel} л.`],
      ['Ускорение', `−${pct(Math.round((1 - cfg.speedFactor) * 100))}% / ур.`],
      ['Фиксация', fmtLock(cfg.lockDelayMs)],
    ];
    rows.forEach(([label, value], i) => {
      const y = 15 + i;
      c.text(left, y, label, labelSid);
      c.right(y, right, value, valueSid);
    });

    c.center(20, meta.lines[0], style(P.muted, fill), x, cardW);
    c.center(21, meta.lines[1], style(P.muted, fill), x, cardW);

    if (current) {
      c.center(22, '✓ ВЫБРАНО', style(P.green, fill, 'b'), x, cardW);
    } else if (cursor) {
      c.center(22, 'ENTER — ВЫБРАТЬ', style(P.gold, fill, 'b'), x, cardW);
    }
  });

  drawFooter(c, 25, '← →  выбрать      ENTER  сохранить      ESC  назад');
  drawFooter(c, 27, 'Сложность не меняет цель: 1000 очков в классике для всех уровней.');
}

// ---------------------------------------------------------------------------
// Экран выбора режима
// ---------------------------------------------------------------------------

function renderMode(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'ВЫБОР РЕЖИМА');

  const diff = app.settings.difficulty;
  const cfg = DIFFICULTIES[diff];
  const xs = [6, 52];
  const cardW = 42;
  const top = 9;
  const cardH = 15;

  const cards = [
    {
      key: 'classic',
      title: '★  КЛАССИЧЕСКИЙ',
      subtitle: 'Цель — 1000 очков',
      color: P.gold,
      desc: [
        'Наберите 1000 очков, пока стакан',
        'не заполнен. Очки приносят только',
        'собранные линии и серии.',
        'Соберите 4 линии сразу — ТЕТРИС!',
      ],
    },
    {
      key: 'endless',
      title: '∞  БЕСКОНЕЧНЫЙ',
      subtitle: 'Игра без финиша',
      color: P.purple,
      desc: [
        'Никаких ограничений по очкам:',
        'играйте, пока стакан не заполнен.',
        `Каждые ${cfg.linesPerLevel} линий скорость растёт —`,
        'сколько очков вы продержитесь?',
      ],
    },
  ];

  cards.forEach((card, index) => {
    const x = xs[index];
    const cursor = index === app.modeIndex;
    const fill = cursor ? P.panelHi : P.panel;
    const border = cursor ? P.accent : P.border;
    drawPanel(c, x, top, cardW, cardH, { border, fill });

    c.center(10, card.title, style(card.color, fill, 'b'), x, cardW);
    c.center(11, card.subtitle, style(P.muted, fill, 'b'), x, cardW);

    card.desc.forEach((line, i) => {
      c.center(13 + i, line, style(P.muted, fill), x, cardW);
    });

    const left = x + 4;
    const right = x + cardW - 5;
    c.text(left, 18, 'Сложность', style(P.muted, fill));
    c.right(18, right, cfg.name, style(DIFF_COLORS[diff], fill, 'b'));
    c.text(left, 19, 'Темп', style(P.muted, fill));
    c.right(19, right, `${cfg.gravityMs} мс / клетка`, style(P.text, fill, 'b'));
    c.text(left, 20, 'Рекорд', style(P.muted, fill));
    const best = app.scores[diff] && app.scores[diff][card.key];
    c.right(20, right, best ? `${fmtInt(best.score)} очк.` : '—', style(best ? P.gold : P.dim, fill, 'b'));

    if (cursor) {
      c.center(22, 'ENTER — начать игру', style(P.gold, fill, 'b'), x, cardW);
    } else {
      c.center(22, 'Выберите режим', style(P.dim, fill), x, cardW);
    }
  });

  drawFooter(c, 25, '← →  выбрать режим      ENTER  начать      ESC  назад');
  drawFooter(c, 27, 'Классика — спринт до 1000 очков. Бесконечный — марафон до заполнения стакана.');
}

// ---------------------------------------------------------------------------
// Экран настроек
// ---------------------------------------------------------------------------

const SETTINGS_ITEMS = [
  { key: 'music', label: 'Музыка' },
  { key: 'sfx', label: 'Звуковые эффекты' },
  { key: 'volume', label: 'Громкость' },
  { key: 'nickname', label: 'Никнейм' },
  { key: 'ghost', label: 'Призрак фигуры' },
  { key: 'grid', label: 'Сетка поля' },
  { key: 'repeatDelay', label: 'Задержка стрелок' },
  { key: 'reset', label: 'Сбросить настройки' },
];

function renderSettings(c, app) {
  const settingsHint = app.settingsIndex === 6 && !app.settingsEditing
    ? '← → изменить (шаг 10 мс), Enter — сбросить на 170 мс.'
    : 'Никнейм используется в мультиплеере вместо имени компьютера.';
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'НАСТРОЙКИ');

  const px = 14;
  const py = 9;
  const pw = 72;
  const ph = 17;
  const fill = P.panel;
  drawPanel(c, px, py, pw, ph, { fill });
  const barX = px + 2;
  const barW = pw - 4;
  const labelX = barX + 3;
  const valueRight = barX + barW - 2;
  const settings = app.settings;
  const editing = Boolean(app.settingsEditing);

  SETTINGS_ITEMS.forEach((item, index) => {
    const y = 10 + index * 2;
    const selected = index === app.settingsIndex;

    let textSid;
    let mutedSid;
    let accentSid;
    if (selected) {
      c.fill(barX, y, barW, 1, ' ', style(P.bg, P.accent, 'b'));
      c.set(barX, y, '▸', style(P.bg, P.accent, 'b'));
      textSid = style(P.bg, P.accent, 'b');
      mutedSid = style([110, 90, 15], P.accent, 'b');
      accentSid = style(P.bg, P.accent, 'b');
    } else {
      c.set(barX, y, ' ', style(P.text, P.panel));
      textSid = item.key === 'reset' ? style(P.muted, P.panel, 'b') : style(P.text, P.panel, 'b');
      mutedSid = style(P.dim, P.panel);
      accentSid = style(P.cyan, P.panel, 'b');
    }

    c.text(labelX, y, item.label, textSid);

    if (item.key === 'music' || item.key === 'sfx' || item.key === 'ghost' || item.key === 'grid') {
      const on = Boolean(settings[item.key]);
      const stateText = on ? 'ВКЛ' : 'ВЫКЛ';
      const stateSid = selected ? accentSid : on ? style(P.green, P.panel, 'b') : style(P.red, P.panel, 'b');
      const decorated = selected ? `‹ ${stateText} ›` : stateText;
      c.right(y, valueRight, decorated, stateSid);
    } else if (item.key === 'volume') {
      const barStart = barX + 24;
      const barLen = 22;
      const filled = Math.round((settings.volume / 100) * barLen);
      for (let i = 0; i < barLen; i += 1) {
        if (i < filled) {
          c.set(barStart + i, y, '█', selected ? accentSid : style(P.cyan, P.panel, 'b'));
        } else {
          c.set(barStart + i, y, '░', selected ? mutedSid : style(P.border, P.panel, 'b'));
        }
      }
      const valueText = selected ? `‹ ${settings.volume}% ›` : `${settings.volume}%`;
      c.right(y, valueRight, valueText, selected ? accentSid : style(P.text, P.panel, 'b'));
    } else if (item.key === 'repeatDelay') {
      const ms = storage.clampRepeatDelay(settings.repeatDelay);
      const valueText = selected ? `‹ ${ms} мс ›` : `${ms} мс`;
      c.right(y, valueRight, valueText, selected ? accentSid : style(P.cyan, P.panel, 'b'));
    } else if (item.key === 'nickname') {
      const rawNick = settings.nickname || '';
      const isEditing = selected && editing;
      const avail = valueRight - (barX + 24) + 1;
      if (isEditing) {
        if (rawNick) {
          c.right(y, valueRight, truncate(`${rawNick}_`, avail), accentSid);
        } else {
          c.right(y, valueRight, truncate('введите ник', avail), mutedSid);
        }
      } else {
        const valueText = rawNick;
        c.right(y, valueRight, truncate(valueText, avail), selected ? accentSid : style(P.cyan, P.panel, 'b'));
      }
    } else if (item.key === 'reset') {
      c.right(y, valueRight, 'ENTER', selected ? accentSid : style(P.dim, P.panel, 'b'));
    }
  });

  let settingsNote = 'Изменения сохраняются автоматически';
  let settingsNoteColor = P.dim;
  let settingsNoteBold = false;
  if (app.settingsEditError) {
    settingsNote = app.settingsEditError;
    settingsNoteColor = P.red;
    settingsNoteBold = true;
  } else if (editing) {
    settingsNote = 'Введите никнейм: Enter — сохранить, Esc — отменить';
    settingsNoteColor = P.gold;
    settingsNoteBold = true;
  }
  c.center(23, truncate(settingsNote, pw - 4), style(settingsNoteColor, fill, settingsNoteBold ? 'b' : ''), px, pw);

  drawFooter(c, 26, editing
    ? 'Ввод текста      Backspace  удалить      ENTER  сохранить      ESC  отменить'
    : '↑ ↓  выбрать      ← →  изменить      ENTER  изменить / переключить      ESC  назад');
  drawFooter(c, 28, settingsHint);
}

// ---------------------------------------------------------------------------
// Экран рекордов
// ---------------------------------------------------------------------------

function renderRecords(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'РЕКОРДЫ');

  const px = 8;
  const py = 9;
  const pw = 84;
  const ph = 15;
  const fill = P.panel;
  drawPanel(c, px, py, pw, ph, { fill });

  const diffX = 12;
  const colClassic = 28;
  const colEndless = 59;
  const colW = 29;

  c.text(diffX, 10, 'СЛОЖНОСТЬ', style(P.muted, fill, 'b'));
  c.center(10, 'КЛАССИЧЕСКИЙ', style(P.gold, fill, 'b'), colClassic, colW);
  c.center(10, 'БЕСКОНЕЧНЫЙ', style(P.purple, fill, 'b'), colEndless, colW);
  drawHr(c, 11, 11, 80, fill, P.headerLine);

  DIFFICULTY_ORDER.forEach((diff, i) => {
    const cfg = DIFFICULTIES[diff];
    const color = DIFF_COLORS[diff];
    const y = 12 + i * 3;

    c.text(diffX, y, `● ${cfg.name}`, style(color, fill, 'b'));

    const cells = [
      { mode: 'classic', x: colClassic },
      { mode: 'endless', x: colEndless },
    ];
    for (const cell of cells) {
      const rec = app.scores[diff] && app.scores[diff][cell.mode];
      if (rec) {
        c.center(y, `${fmtInt(rec.score)} очк.`, style(P.text, fill, 'b'), cell.x, colW);
        c.center(y + 1, `линий ${rec.lines} · ур. ${rec.level} · ${fmtTime(rec.timeMs)}`, style(P.muted, fill), cell.x, colW);
      } else {
        c.center(y, '—', style(P.dim, fill, 'b'), cell.x, colW);
        c.center(y + 1, 'нет результата', style(P.dim, fill), cell.x, colW);
      }
    }
  });

  c.center(22, 'Лучший результат хранится отдельно для каждой сложности и режима.', style(P.dim, fill), px, pw);

  drawFooter(c, 25, 'ESC / ENTER — назад в меню');
  drawFooter(c, 27, 'Сыграйте партию, чтобы вписать своё имя в историю рекордов.');
}

// ---------------------------------------------------------------------------
// Мультиплеер: хаб, создание лобби, пароль, лобби
// ---------------------------------------------------------------------------

function mpModeName(mode) {
  return mode === 'endless' ? 'Бесконечный' : 'Классический';
}

function drawMpHubItem(c, { y, barX, barW, fill, selected, title, right = '', subtitle, accent }) {
  const maxTitle = barW - (right ? vw(right) + 5 : 4);
  if (selected) {
    const sid = style(P.bg, P.accent, 'b');
    c.fill(barX, y, barW, 1, ' ', sid);
    c.set(barX, y, '▸', sid);
    c.text(barX + 2, y, truncate(title, maxTitle), sid);
    if (right) c.right(y, barX + barW - 1, right, sid);
    c.text(barX + 2, y + 1, truncate(subtitle, barW - 4), style(P.muted, fill));
  } else {
    c.text(barX + 2, y, truncate(title, maxTitle), style(accent || P.text, fill, 'b'));
    if (right) c.right(y, barX + barW - 1, right, style(P.text, fill, 'b'));
    c.text(barX + 2, y + 1, truncate(subtitle, barW - 4), style(P.dim, fill));
  }
}

function renderMpHub(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'МУЛЬТИПЛЕЕР · ЛОКАЛЬНАЯ СЕТЬ');

  const fill = P.panel;
  const px = 6;
  const py = 9;
  const pw = 88;
  const ph = 16;
  drawPanel(c, px, py, pw, ph, { fill });
  const barX = px + 2;
  const barW = pw - 4;

  const lobbies = Array.isArray(app.mpLobbies) ? app.mpLobbies : [];
  const total = 1 + lobbies.length;
  const selected = Math.max(0, Math.min(total - 1, Number(app.mpSelected) || 0));

  c.text(px + 3, 10, 'ЛОББИ В ВАШЕЙ СЕТИ', style(P.muted, fill, 'b'));
  c.right(10, px + pw - 4, lobbies.length ? `найдено: ${lobbies.length}` : 'поиск…', style(P.dim, fill));
  drawHr(c, px + 3, 11, pw - 6, fill, P.headerLine);

  const maxVisible = 5;
  let start = 0;
  if (selected >= maxVisible) start = selected - maxVisible + 1;
  start = Math.min(start, Math.max(0, total - maxVisible));

  for (let slot = 0; slot < maxVisible; slot += 1) {
    const idx = start + slot;
    if (idx >= total) break;
    const y = 12 + slot * 2;
    const isSelected = idx === selected;
    if (idx === 0) {
      drawMpHubItem(c, {
        y,
        barX,
        barW,
        fill,
        selected: isSelected,
        title: '+  СОЗДАТЬ ЛОББИ',
        subtitle: 'Стать хостом и открыть своё лобби в локальной сети',
        accent: P.cyan,
      });
    } else {
      const lobby = lobbies[idx - 1];
      const full = lobby.players >= lobby.maxPlayers;
      const modeName = lobby.mode === 'endless' ? 'БЕСКОНЕЧНЫЙ' : 'КЛАССИЧЕСКИЙ';
      const diffCfg = DIFFICULTIES[lobby.difficulty] || DIFFICULTIES.normal;
      const right = `${lobby.players}/${lobby.maxPlayers}  ${modeName} · ${diffCfg.upper}`;
      const lock = lobby.hasPassword ? '● ПАРОЛЬ' : '○ без пароля';
      drawMpHubItem(c, {
        y,
        barX,
        barW,
        fill,
        selected: isSelected,
        title: lobby.name || 'Лобби',
        right,
        subtitle: `Хост: ${lobby.hostName}   ·   ${lock}${full ? '   ·   ЗАПОЛНЕНО' : ''}   ·   ${lobby.address}`,
        accent: lobby.hasPassword ? P.orange : P.green,
      });
    }
  }

  if (lobbies.length === 0) {
    const dots = '.'.repeat(1 + (Math.floor((app.now || 0) / 380) % 3));
    c.center(15, `Поиск лобби в локальной сети${dots}`, style(P.muted, fill, 'b'), px, pw);
    c.center(17, 'Пока никого нет — создайте лобби, и его увидят все игроки в этой сети.', style(P.dim, fill), px, pw);
    c.center(19, 'Компьютеры должны быть подключены к одной локальной сети (Wi-Fi или кабель).', style(P.dim, fill), px, pw);
  }

  if (app.mpNotice && (app.now || 0) < app.mpNotice.until) {
    c.center(22, truncate(app.mpNotice.text, 72), style(app.mpNotice.color || P.gold, fill, 'b'), px, pw);
  }

  const ips = Array.isArray(app.mpAddresses) && app.mpAddresses.length ? app.mpAddresses.join(', ') : 'нет сети';
  drawFooter(c, 26, '↑ ↓  выбор      ENTER  создать / подключиться      R  обновить      ESC  в меню');
  drawFooter(c, 28, `Ваш адрес: ${ips}   ·   Лобби находятся в локальной сети автоматически`);
}

function renderMpCreate(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'СОЗДАНИЕ ЛОББИ');

  const form = app.mpForm || {
    lobbyName: '',
    modeIndex: 0,
    difficultyIndex: 1,
    maxPlayers: 2,
    password: '',
    field: 0,
    error: '',
    creating: false,
  };
  const fill = P.panel;
  const px = 14;
  const py = 9;
  const pw = 72;
  const ph = 16;
  drawPanel(c, px, py, pw, ph, { fill });
  const barX = px + 2;
  const barW = pw - 4;
  const labelX = barX + 3;
  const valueX = barX + 24;
  const valueRight = barX + barW - 3;
  const rows = [11, 13, 15, 17, 19, 21];
  const labels = ['Название', 'Режим', 'Сложность', 'Макс. игроков', 'Пароль'];
  const field = Math.max(0, Math.min(5, Number(form.field) || 0));
  const editable = !form.creating;

  for (let i = 0; i < 6; i += 1) {
    const y = rows[i];
    const selected = i === field;
    const sid = style(P.bg, P.accent, 'b');
    if (selected) {
      c.fill(barX, y, barW, 1, ' ', sid);
      c.set(barX, y, '▸', sid);
    }
    if (i === 5) {
      const label = form.creating ? 'ОТКРЫВАЕМ ЛОББИ…' : 'СОЗДАТЬ ЛОББИ';
      c.center(y, `${selected ? '▶ ' : '  '}${label}`, selected ? sid : style(P.cyan, fill, 'b'), barX, barW);
      continue;
    }

    c.text(labelX, y, labels[i], selected ? sid : style(P.muted, fill, 'b'));
    const muted = selected ? style([110, 90, 15], P.accent, 'b') : style(P.dim, fill);
    const valSid = selected ? sid : style(P.text, fill, 'b');

    if (i === 0) {
      const value = form.lobbyName || '';
      const isText = selected && editable;
      if (value) {
        c.text(valueX, y, truncate(value + (isText ? '_' : ''), valueRight - valueX + 1), isText ? valSid : style(P.text, fill, 'b'));
      } else {
        c.text(valueX, y, isText ? '_' : '(по умолчанию)', isText ? valSid : muted);
      }
    } else if (i === 1) {
      const endless = form.modeIndex === 1;
      const modeText = endless ? 'Бесконечный' : 'Классический';
      const desc = endless ? 'игра без финиша' : 'до 1000 очков';
      c.text(valueX, y, desc, selected ? muted : style(P.muted, fill));
      c.right(y, valueRight, selected ? `‹ ${modeText} ›` : modeText, selected ? sid : style(endless ? P.purple : P.gold, fill, 'b'));
    } else if (i === 2) {
      const keys = DIFFICULTY_ORDER;
      const key = keys[Math.max(0, Math.min(keys.length - 1, Number(form.difficultyIndex) || 0))];
      const cfg = DIFFICULTIES[key];
      const color = DIFF_COLORS[key];
      const desc = `${cfg.gravityMs} мс / клетка`;
      c.text(valueX, y, desc, selected ? muted : style(P.muted, fill));
      c.right(y, valueRight, selected ? `‹ ${cfg.name} ›` : cfg.name, selected ? sid : style(color, fill, 'b'));
    } else if (i === 3) {
      const mp = form.maxPlayers;
      const note = mp === 2 ? 'дуэль' : `до ${mp} игроков`;
      c.text(valueX, y, note, selected ? muted : style(P.muted, fill));
      c.right(y, valueRight, selected ? `‹ ${mp} ›` : String(mp), selected ? sid : style(P.cyan, fill, 'b'));
    } else if (i === 4) {
      const has = (form.password || '').length > 0;
      const masked = '•'.repeat(Array.from(form.password || '').length);
      if (has) {
        c.text(valueX, y, truncate(masked + (selected && editable ? '_' : ''), 22), selected && editable ? valSid : style(P.text, fill, 'b'));
      } else {
        c.text(valueX, y, selected && editable ? '_' : 'без пароля', selected && editable ? valSid : muted);
      }
      if (selected) c.right(y, valueRight, 'необязательно', style([110, 90, 15], P.accent, 'b'));
    }
  }

  if (form.error) c.center(22, truncate(form.error, 62), style(P.red, fill, 'b'), px, pw);

  drawFooter(c, 26, '↑ ↓  поле      ← →  изменить      ENTER  далее / создать      ESC  назад');
  drawFooter(c, 28, 'Никнейм берётся из настроек. Остальные игроки в этой сети увидят лобби автоматически.');
}

function renderMpPassword(c, app) {
  c.clear(style(P.text, P.bg));
  drawLogo(c, 1);
  drawTitle(c, 7, 'ПОДКЛЮЧЕНИЕ К ЛОББИ');

  const join = app.mpJoin;
  if (!join) {
    drawFooter(c, 28, 'ESC — назад в хаб');
    return;
  }
  const lobby = join.lobby || {};
  const fill = P.panel;
  const px = 20;
  const py = 9;
  const pw = 60;
  const ph = 16;
  drawPanel(c, px, py, pw, ph, { fill });

  c.center(11, truncate(lobby.name || 'Лобби', pw - 6), style(P.gold, fill, 'b'), px, pw);
  c.center(12, `Хост: ${lobby.hostName || '—'}  ·  ${mpModeName(lobby.mode)}  ·  ${lobby.players || 0}/${lobby.maxPlayers || 2} игр.`, style(P.muted, fill), px, pw);
  drawHr(c, px + 4, 13, pw - 8, fill, P.headerLine);

  const hasPassword = Boolean(lobby.hasPassword);
  if (join.connecting) {
    const dots = '.'.repeat(1 + (Math.floor((app.now || 0) / 320) % 3));
    c.center(17, `Подключение${dots}`, style(P.cyan, fill, 'b'), px, pw);
    if (join.error) c.center(21, truncate(join.error, pw - 6), style(P.red, fill, 'b'), px, pw);
  } else if (hasPassword) {
    c.center(15, 'Это лобби защищено паролем', style(P.muted, fill), px, pw);
    c.center(16, 'Введите пароль', style(P.text, fill, 'b'), px, pw);
    const fx = px + 8;
    const fy = 18;
    const fw = pw - 16;
    const fh = 3;
    drawPanel(c, fx, fy, fw, fh, { border: P.accent, fill: P.panelHi });
    const masked = '•'.repeat(Array.from(join.password || '').length);
    const shown = masked ? `${masked}_` : '_';
    c.center(fy + 1, truncate(shown, fw - 4), style(P.white, P.panelHi, 'b'), fx, fw);
    if (join.error) c.center(22, truncate(join.error, pw - 6), style(P.red, fill, 'b'), px, pw);
    else c.center(22, 'Пароль спрашивается у каждого, кто подключается к лобби', style(P.dim, fill), px, pw);
  } else {
    c.center(16, 'Не удалось подключиться', style(P.red, fill, 'b'), px, pw);
    c.center(18, truncate(join.error || 'Хост недоступен', pw - 6), style(P.muted, fill), px, pw);
    c.center(20, 'Проверьте, что хост всё ещё в сети', style(P.dim, fill), px, pw);
  }

  const hint = hasPassword && !join.connecting
    ? 'Введите пароль      ENTER  подключиться      ESC  назад'
    : 'ESC  отмена';
  drawFooter(c, 26, hint);
  drawFooter(c, 28, 'Лобби в локальной сети видны автоматически — пароль защищает вход.');
}

// 8 контрастных цветов по кругу оттенков: у каждого игрока в лобби свой.
const CHAT_NAME_COLORS = [
  [255, 99, 110], // красный
  [255, 159, 64], // оранжевый
  [250, 220, 60], // жёлтый
  [80, 230, 120], // зелёный
  [40, 220, 240], // голубой
  [110, 150, 255], // синий
  [190, 130, 255], // фиолетовый
  [255, 120, 200], // розовый
];

function playerChatColor(player, fallbackIndex = 0) {
  const palette = CHAT_NAME_COLORS;
  if (player && Number.isInteger(player.color) && player.color >= 0) {
    return palette[player.color % palette.length];
  }
  return palette[((Number(fallbackIndex) || 0) % palette.length + palette.length) % palette.length];
}

function chatNameColor(message, app) {
  if (message && Number.isInteger(message.color) && message.color >= 0) {
    return playerChatColor(message);
  }
  const players = app && app.mpLobby && Array.isArray(app.mpLobby.players) ? app.mpLobby.players : [];
  const index = players.findIndex((p) => p.id === (message && message.from));
  if (index >= 0) return playerChatColor(players[index], index);
  const key = String((message && (message.from || message.name)) || '');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return playerChatColor(null, hash);
}

function drawChatLine(c, x, y, message, maxWidth, fill, app) {
  const name = truncate((message && message.name) || 'Игрок', 16);
  const textRaw = String((message && message.text) || '');
  const room = maxWidth - vw(name) - 2;
  if (room <= 0) return;
  drawSegments(c, x, y, [
    [name, style(chatNameColor(message, app), fill, 'b')],
    [': ', style(P.muted, fill)],
    [truncate(textRaw, room), style(P.text, fill)],
  ]);
}

function renderMpLobby(c, app) {
  c.clear(style(P.text, P.bg));
  // Отступ сверху (строка 0) и такой же отступ между логотипом и заголовком (строка 6).
  drawLogo(c, 1);
  drawTitle(c, 7, 'ЛОББИ ОЖИДАНИЯ');

  const lobby = app.mpLobby;
  if (!lobby) {
    drawFooter(c, 29, 'ESC — назад в хаб');
    return;
  }
  const fill = P.panel;
  const lx = 6;
  const ly = 9;
  const lw = 42;
  const lh = 12;
  drawPanel(c, lx, ly, lw, lh, { fill });
  c.text(lx + 3, 10, 'ИНФОРМАЦИЯ', style(P.muted, fill, 'b'));
  drawHr(c, lx + 3, 11, lw - 6, fill, P.headerLine);

  const endless = lobby.mode === 'endless';
  const diffKey = DIFFICULTIES[lobby.difficulty] ? lobby.difficulty : 'normal';
  const diffCfg = DIFFICULTIES[diffKey];
  const diffColor = DIFF_COLORS[diffKey];
  const cursor = ((Number(app.mpLobbyCursor) || 0) % 2 + 2) % 2;
  const barX = lx + 2;
  const barW = lw - 4;
  const infoRows = [
    { y: 12, label: 'Название', value: truncate(lobby.name || 'Лобби', 18), color: P.text },
    { y: 13, label: 'Хост', value: truncate(lobby.hostName || '—', 16), color: P.text },
    {
      y: 14,
      label: 'Режим',
      value: mpModeName(lobby.mode),
      color: endless ? P.purple : P.gold,
      editable: Boolean(lobby.isHost),
      editIndex: 0,
    },
    {
      y: 15,
      label: 'Сложность',
      value: diffCfg.name,
      color: diffColor,
      editable: Boolean(lobby.isHost),
      editIndex: 1,
    },
    { y: 16, label: 'Макс. игроков', value: String(lobby.maxPlayers || 2), color: P.text },
    { y: 17, label: 'Пароль', value: lobby.hasPassword ? 'установлен' : 'нет', color: lobby.hasPassword ? P.orange : P.text },
  ];
  infoRows.forEach((row) => {
    const isSelected = row.editable && lobby.isHost && cursor === row.editIndex;
    if (isSelected) {
      const sid = style(P.bg, P.accent, 'b');
      c.fill(barX, row.y, barW, 1, ' ', sid);
      c.set(barX, row.y, '▸', sid);
      c.text(lx + 4, row.y, row.label, sid);
      c.right(row.y, lx + lw - 4, `‹ ${row.value} ›`, sid);
      return;
    }
    c.text(lx + 4, row.y, row.label, style(P.muted, fill));
    c.right(row.y, lx + lw - 4, row.value, style(row.color, fill, 'b'));
  });

  drawHr(c, lx + 3, 18, lw - 6, fill, P.headerLine);
  c.text(lx + 4, 19, 'Ваша роль', style(P.muted, fill));
  c.right(19, lx + lw - 4, lobby.isHost ? 'ХОСТ' : 'ГОСТЬ', style(lobby.isHost ? P.gold : P.cyan, fill, 'b'));

  const rx = 50;
  const ry = 9;
  const rw = 44;
  const rh = 12;
  drawPanel(c, rx, ry, rw, rh, { fill });
  const players = Array.isArray(lobby.players) ? lobby.players : [];
  const self = players.find((p) => p.id === lobby.youId);
  c.text(rx + 3, 10, 'ИГРОКИ', style(P.muted, fill, 'b'));
  c.right(10, rx + rw - 4, `${players.length} / ${lobby.maxPlayers || 2}`, style(P.cyan, fill, 'b'));
  drawHr(c, rx + 3, 11, rw - 6, fill, P.headerLine);

  const maxShown = 8;
  for (let i = 0; i < maxShown; i += 1) {
    const y = 12 + i;
    const p = players[i];
    if (!p) {
      if (i < (lobby.maxPlayers || 2)) c.text(rx + 5, y, '· свободное место', style(P.dim, fill));
      continue;
    }
    const isSelf = p.id === lobby.youId;
    const name = truncate(p.name || 'Игрок', 17);
    // Подсветка игрока в списке тем же цветом, что и его никнейм в чате.
    const playerColor = playerChatColor(p, i);
    const rowSid = style(playerColor, fill, 'b');
    c.text(rx + 3, y, isSelf ? '▸' : ' ', isSelf ? style(playerColor, fill, 'b') : style(P.text, fill));
    c.text(rx + 5, y, truncate(`${p.isHost ? '★ ' : '• '}${name}`, 20), rowSid);
    let tag;
    let tagColor;
    if (p.isHost) {
      tag = 'ХОСТ';
      tagColor = P.gold;
    } else {
      const ready = Boolean(p.ready);
      tag = ready ? 'ГОТОВ' : 'НЕ ГОТОВ';
      tagColor = ready ? P.green : P.orange;
    }
    c.right(y, rx + rw - 4, tag, style(tagColor, fill, 'b'));
  }

  // --- Чат лобби ---
  const cx = 6;
  const cy = 21;
  const cw = 88;
  const ch = 6;
  drawPanel(c, cx, cy, cw, ch, { fill });

  const allMessages = Array.isArray(app.mpChat) ? app.mpChat : [];
  const total = allMessages.length;
  const windowSize = 3;
  const maxScroll = Math.max(0, total - windowSize);
  const scroll = Math.max(0, Math.min(maxScroll, Number(app.mpChatScroll) || 0));
  const end = total - scroll;
  const start = Math.max(0, end - windowSize);
  const messages = allMessages.slice(start, end);

  const chatTitle = scroll > 0 ? ` ЧАТ ЛОББИ · ${end}/${total} ` : ' ЧАТ ЛОББИ ';
  c.text(cx + 3, cy, chatTitle, style(P.muted, fill, 'b'));
  c.right(cy, cx + cw - 3, ' PgUp/PgDn или [ ] — прокрутка ', style(P.dim, fill));

  if (messages.length === 0) {
    c.center(23, 'Чат пуст — нажмите T, чтобы написать сообщение', style(P.dim, fill), cx, cw);
  } else {
    const startRow = 24 - (messages.length - 1);
    messages.forEach((message, i) => {
      drawChatLine(c, cx + 2, startRow + i, message, cw - 4, fill, app);
    });
  }

  const editing = app.mpChatInput !== null && app.mpChatInput !== undefined;
  const inputY = 25;
  if (editing) {
    const sid = style(P.bg, P.accent, 'b');
    c.fill(cx + 2, inputY, cw - 4, 1, ' ', sid);
    const raw = String(app.mpChatInput || '');
    if (raw) c.text(cx + 3, inputY, truncate(`▸ ${raw}_`, cw - 6), sid);
    else c.text(cx + 3, inputY, '▸ введите сообщение…', style([110, 90, 15], P.accent, 'b'));
  } else {
    c.text(cx + 3, inputY, '[ T ] написать сообщение в чат', style(P.cyan, fill, 'b'));
  }

  const noticeActive = app.mpNotice && (app.now || 0) < app.mpNotice.until;
  if (editing) {
    drawFooter(c, 28, 'Ввод сообщения      ENTER  отправить      ESC  отмена');
  } else if (lobby.isHost) {
    drawFooter(c, 28, '↑ ↓  настройка      ← →  изменить      ENTER  начать      T  чат      ESC  закрыть');
  } else {
    drawFooter(c, 28, 'ENTER / ПРОБЕЛ  готов / не готов      T  чат      ESC  покинуть лобби');
  }

  if (noticeActive) {
    c.center(29, truncate(app.mpNotice.text, 90), style(app.mpNotice.color || P.gold, P.bg, 'b'), 0, WIDTH);
    return;
  }

  if (lobby.isHost) {
    const guests = players.filter((p) => !p.isHost);
    if (players.length < 2) {
      drawFooter(c, 29, 'Ожидаем второго игрока… Для старта нужно минимум 2 участника.');
    } else if (guests.some((p) => !p.ready)) {
      drawFooter(c, 29, 'Ожидаем готовности игроков… Игроки должны нажать «Готов».');
    } else {
      drawFooter(c, 29, 'Все игроки готовы! Нажмите ENTER — матч начнётся одновременно у всех.');
    }
  } else if (self && self.ready) {
    const dots = '.'.repeat(1 + (Math.floor((app.now || 0) / 380) % 3));
    drawFooter(c, 29, `Вы готовы. Ждём, пока хост начнёт игру${dots}`);
  } else {
    drawFooter(c, 29, 'Вы не готовы. Нажмите ENTER или ПРОБЕЛ, когда будете готовы к игре.');
  }
}

// ---------------------------------------------------------------------------
// Мультиплеер: игровой экран и оверлеи
// ---------------------------------------------------------------------------

function mpSortedStates(match, finalSort = false) {
  const states = Array.isArray(match && match.states) ? match.states.slice() : [];
  const winnerId = match && match.winnerId;
  states.sort((a, b) => {
    if (finalSort) {
      if (a.id === winnerId && b.id !== winnerId) return -1;
      if (b.id === winnerId && a.id !== winnerId) return 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (b.lines !== a.lines) return b.lines - a.lines;
    return 0;
  });
  return states;
}

function renderMpGameBase(c, app) {
  const game = app.game;
  const match = app.mpMatch;
  const settings = app.settings;
  const diff = game.difficulty;
  const cfg = game.config;
  const mode = game.mode;
  const diffColor = DIFF_COLORS[diff];
  const modeColor = MODE_COLORS[mode];

  c.clear(style(P.text, P.bg));
  drawMiniLogo(c, 4, 1);
  c.text(17, 1, '· СЕТЬ', style(P.cyan, P.bg, 'b'));

  centerSegments(c, 1, [
    ['СЕТЕВОЙ МАТЧ', style(P.cyan, P.bg, 'b')],
    ['  ·  ', style(P.dim, P.bg)],
    [MODES[mode].upper, style(modeColor, P.bg, 'b')],
    ['  ·  ', style(P.dim, P.bg)],
    [cfg.upper, style(diffColor, P.bg, 'b')],
  ]);
  drawAudioSegments(c, app, P.bg, 95, 1);
  c.hline(4, 2, 92, '─', style(P.headerLine, P.bg));

  drawPanel(c, 4, 4, 30, 22, { fill: P.panel });
  drawPanel(c, 62, 4, 34, 22, { fill: P.panel });

  const boardFill = style(P.text, P.boardBg);
  c.box(37, 4, 22, 22, style(P.boardBorder, P.boardBg, 'b'), boardFill, 'double');
  drawBoardCells(c, app, game, settings, 38, 5);

  // Левая панель — собственный счёт и прогресс.
  const lpanelX = 7;
  const lpanelRight = 30;
  const panelSid = P.panel;
  c.text(lpanelX, 5, 'СЧЁТ', style(P.muted, panelSid, 'b'));
  const scoreHot = app.scoreFlashUntil && app.now < app.scoreFlashUntil;
  drawBigNumber(c, game.score, 5, 28, 6, style(scoreHot ? P.gold : P.white, panelSid, 'b'));

  const progress = game.getProgress();
  if (mode === 'classic') {
    c.text(lpanelX, 12, 'ЦЕЛЬ', style(P.muted, panelSid, 'b'));
    c.right(12, lpanelRight, `${fmtInt(CLASSIC_TARGET)} ОЧКОВ`, style(P.gold, panelSid, 'b'));
    const barLen = 24;
    const filled = Math.max(0, Math.min(barLen, Math.round(progress.ratio * barLen)));
    const barColor = progress.ratio >= 0.5 ? P.gold : P.cyan;
    for (let i = 0; i < barLen; i += 1) {
      if (i < filled) c.set(lpanelX + i, 13, '█', style(barColor, panelSid, 'b'));
      else c.set(lpanelX + i, 13, '░', style(P.border, panelSid, 'b'));
    }
    if (progress.remaining > 0) c.text(lpanelX, 14, `ОСТАЛОСЬ ${fmtInt(progress.remaining)}`, style(P.muted, panelSid));
    else c.text(lpanelX, 14, 'ЦЕЛЬ ДОСТИГНУТА!', style(P.green, panelSid, 'b'));
  } else {
    c.text(lpanelX, 12, 'РЕЖИМ', style(P.muted, panelSid, 'b'));
    c.right(12, lpanelRight, '∞ БЕСКОНЕЧНЫЙ', style(P.purple, panelSid, 'b'));
    const barLen = 24;
    const filled = Math.max(0, Math.min(barLen, Math.round(progress.ratio * barLen)));
    for (let i = 0; i < barLen; i += 1) {
      if (i < filled) c.set(lpanelX + i, 13, '█', style(P.purple, panelSid, 'b'));
      else c.set(lpanelX + i, 13, '░', style(P.border, panelSid, 'b'));
    }
    c.text(lpanelX, 14, `ДО УР. ${game.level + 1}: ${progress.needed} ЛИН.`, style(P.muted, panelSid));
  }

  const stat = (y, label, value, valueColor, bold = true) => {
    c.text(lpanelX, y, label, style(P.muted, panelSid));
    c.right(y, lpanelRight, value, style(valueColor, panelSid, bold ? 'b' : ''));
  };
  stat(16, 'УРОВЕНЬ', String(game.level), P.cyan);
  stat(17, 'ЛИНИИ', fmtInt(game.lines), P.text);
  stat(18, 'ВРЕМЯ', fmtTime(game.elapsed), P.text);
  stat(19, 'СЛОЖНОСТЬ', cfg.name, diffColor);
  const ranked = mpSortedStates(match);
  const myRank = Math.max(0, ranked.findIndex((s) => s.id === match.youId)) + 1;
  stat(21, 'МЕСТО', `${myRank} ИЗ ${ranked.length || 1}`, myRank === 1 ? P.gold : P.text);

  if (app.toast && app.now < app.toast.until) {
    c.center(23, truncate(app.toast.text, 26), style(app.toast.color, panelSid, 'b'), 5, 28);
  }
  if (game.combo >= 2) {
    c.center(24, `СЕРИЯ ×${game.combo}`, style(P.orange, panelSid, 'b'), 5, 28);
  }

  // Правая панель — живая таблица игроков.
  const rpanelX = 64;
  const rpanelRight = 93;
  const states = mpSortedStates(match);
  c.text(rpanelX, 5, 'СОСТЯЗАНИЕ', style(P.muted, panelSid, 'b'));
  c.right(5, rpanelRight, `${states.length} ИГР.`, style(P.dim, panelSid, 'b'));
  c.text(rpanelX, 7, 'ИГРОК', style(P.dim, panelSid, 'b'));
  c.right(7, 83, 'ОЧКИ', style(P.dim, panelSid, 'b'));
  c.right(7, rpanelRight, 'СТАТУС', style(P.dim, panelSid, 'b'));
  drawHr(c, rpanelX, 8, rpanelRight - rpanelX + 1, panelSid, P.headerLine);

  states.slice(0, 8).forEach((st, i) => {
    const y = 9 + i;
    const isSelf = st.id === match.youId;
    const isWinner = match.winnerId && st.id === match.winnerId;
    const sid = isSelf ? style(P.cyan, panelSid, 'b') : style(P.text, panelSid, 'b');
    c.text(rpanelX, y, isSelf ? '▸' : ' ', style(P.cyan, panelSid, 'b'));
    c.text(rpanelX + 2, y, truncate(st.name || 'Игрок', 10), sid);
    c.right(y, 83, truncate(fmtInt(st.score), 7), isSelf ? sid : style(P.text, panelSid, ''));
    const status = isWinner && match.gameOver ? 'ПОБЕДА' : st.finished ? 'ВЫБЫЛ' : 'ИГРА';
    const statusColor = isWinner && match.gameOver ? P.gold : st.finished ? P.red : P.green;
    c.right(y, rpanelRight, status, style(statusColor, panelSid, 'b'));
  });

  drawHr(c, rpanelX, 18, rpanelRight - rpanelX + 1, P.panel, P.headerLine);
  c.text(rpanelX, 19, 'МАТЧ ИДЁТ В РЕАЛЬНОМ ВРЕМЕНИ', style(P.muted, P.panel, 'b'));
  c.text(rpanelX, 20, 'P / ESC — меню выхода', style(P.dim, P.panel));
  c.text(rpanelX, 21, `СТАРТ: ${mode === 'classic' ? 'до 1000 очков' : 'без финиша'}`, style(P.dim, P.panel));

  const audioMini = [
    ['♪ ', settings.music ? style(P.cyan, P.panel, 'b') : style(P.dim, P.panel)],
    [settings.music ? 'вкл' : 'выкл', settings.music ? style(P.muted, P.panel) : style(P.dim, P.panel)],
    ['  ● ', settings.sfx ? style(P.orange, P.panel, 'b') : style(P.dim, P.panel)],
    [settings.sfx ? 'вкл' : 'выкл', settings.sfx ? style(P.muted, P.panel) : style(P.dim, P.panel)],
    [`  ${settings.volume}%`, style(P.dim, P.panel)],
  ];
  centerSegments(c, 24, audioMini, 62, 34);

  const tip = mode === 'classic'
    ? 'СЕТЕВОЙ МАТЧ  ·  ПЕРВЫЙ, КТО НАБЕРЁТ 1000 ОЧКОВ, ПОБЕЖДАЕТ'
    : 'СЕТЕВОЙ МАТЧ  ·  ПОБЕЖДАЕТ ТОТ, КТО ПРОДЕРЖИТСЯ ДОЛЬШЕ ВСЕХ';
  c.center(27, tip, style(P.dim, P.bg, 'b'), 0, WIDTH);
}

function renderMpMatchMenuOverlay(c, app) {
  c.dimAll(0.42);
  const x = 22;
  const y = 8;
  const w = 56;
  const h = 15;
  const fill = P.panelHi;
  const isHost = Boolean(app.mpHost);
  drawPanel(c, x, y, w, h, { border: P.accent, fill });

  c.center(10, 'МЕНЮ МАТЧА', style(P.gold, fill, 'b'), x, w);
  c.center(11, 'Игра продолжается — паузы в сети нет', style(P.muted, fill), x, w);

  const options = [
    'ПРОДОЛЖИТЬ ИГРУ',
    isHost ? 'ЗАВЕРШИТЬ МАТЧ И В ЛОББИ' : 'ВЫЙТИ В ЛОББИ',
    'ВЫЙТИ В МЕНЮ',
  ];
  const barX = 25;
  const barW = 50;
  options.forEach((label, i) => {
    const ry = 13 + i * 2;
    const selected = i === (Number(app.mpMenuIndex) || 0);
    if (selected) {
      const sid = style(P.bg, P.accent, 'b');
      c.fill(barX, ry, barW, 1, ' ', sid);
      c.set(barX, ry, '▸', sid);
      c.center(ry, label, sid, barX, barW);
    } else {
      c.center(ry, label, style(P.muted, fill, 'b'), barX, barW);
    }
  });

  drawHr(c, x + 4, 19, w - 8, fill, P.headerLine);
  c.center(20, '↑ ↓  выбор      ENTER  подтвердить', style(P.muted, fill), x, w);
  c.center(21, 'ESC / P  вернуться в игру', style(P.dim, fill), x, w);
}

function renderMpWaitOverlay(c, app) {
  const match = app.mpMatch;
  if (!match) return;
  const x = 26;
  const y = 9;
  const w = 48;
  const h = 14;
  const fill = P.panelHi;
  const won = match.localOutcome === 'win';
  drawPanel(c, x, y, w, h, { border: won ? P.gold : P.red, fill });
  c.center(11, won ? 'ЦЕЛЬ ДОСТИГНУТА!' : 'ВЫ ЗАВЕРШИЛИ ИГРУ', style(won ? P.gold : P.red, fill, 'b'), x, w);
  c.center(12, won ? '1000 очков набраны — ждём соперников' : 'Стакан заполнен — ждём соперников', style(P.muted, fill), x, w);
  drawBigNumber(c, app.game ? app.game.score : 0, x + 1, w - 2, 14, style(won ? P.gold : P.white, fill, 'b'));
  const dots = '.'.repeat(1 + (Math.floor((app.now || 0) / 350) % 3));
  c.center(20, `Соперники продолжают${dots}`, style(P.cyan, fill, 'b'), x, w);
  c.center(21, 'ESC — выйти в лобби или меню', style(P.dim, fill), x, w);
}

function mpReasonText(reason, winnerName) {
  const who = winnerName || 'Победитель';
  switch (reason) {
    case 'classic_target':
      return `${who} первым набрал 1000 очков!`;
    case 'last_standing':
      return `${who} остался последним на поле!`;
    case 'all_finished':
      return `${who} набрал больше всех очков!`;
    case 'opponent_left':
      return `${who} победил: соперник покинул матч.`;
    default:
      return `${who} побеждает в матче!`;
  }
}

function renderMpResultsOverlay(c, app) {
  const match = app.mpMatch;
  const over = match && match.gameOver;
  if (!over) return;
  c.dimAll(0.24);
  const win = over.winnerId === match.youId;
  const fill = P.panelHi;
  const x = 12;
  const y = 1;
  const w = 76;
  const h = 28;
  const accent = win ? P.gold : P.red;
  drawPanel(c, x, y, w, h, { border: accent, fill });

  const players = mpSortedStates({ states: over.players || [], winnerId: over.winnerId }, true);
  const winner = players.find((p) => p.id === over.winnerId);
  const winnerName = winner ? winner.name : null;

  c.center(3, win ? '★  ПОБЕДА!  ★' : 'МАТЧ ЗАВЕРШЁН', style(accent, fill, 'b'), x, w);
  c.center(4, truncate(mpReasonText(over.reason, winnerName), w - 6), style(P.muted, fill), x, w);
  drawHr(c, x + 3, 5, w - 6, fill, P.headerLine);

  c.text(13, 6, 'МЕСТО', style(P.dim, fill, 'b'));
  c.text(18, 6, 'ИГРОК', style(P.dim, fill, 'b'));
  c.right(6, 57, 'ОЧКИ', style(P.dim, fill, 'b'));
  c.right(6, 65, 'ЛИНИИ', style(P.dim, fill, 'b'));
  c.right(6, 84, 'СТАТУС', style(P.dim, fill, 'b'));
  drawHr(c, x + 3, 7, w - 6, fill, P.headerLine);

  players.slice(0, 8).forEach((p, i) => {
    const ry = 8 + i;
    const isWinner = p.id === over.winnerId;
    const isSelf = p.id === match.youId;
    const sid = isWinner ? style(P.gold, fill, 'b') : isSelf ? style(P.cyan, fill, 'b') : style(P.text, fill, '');
    c.text(15, ry, `${i + 1}.`, sid);
    c.text(18, ry, truncate(`${p.name}${isSelf ? ' (вы)' : ''}`, 22), sid);
    c.right(ry, 57, fmtInt(p.score), sid);
    c.right(ry, 65, String(p.lines || 0), sid);
    const statusText = isWinner ? 'ПОБЕДА' : 'ВЫБЫЛ';
    c.right(ry, 84, statusText, style(isWinner ? P.gold : P.red, fill, 'b'));
  });

  drawHr(c, x + 3, 17, w - 6, fill, P.headerLine);
  const own = players.find((p) => p.id === match.youId);
  if (own) {
    const timeMs = app.game ? app.game.elapsed : 0;
    c.center(18, `ВАШ РЕЗУЛЬТАТ: ${fmtInt(own.score)} ОЧК. · ${own.lines} ЛИНИЙ · УР. ${own.level} · ${fmtTime(timeMs)}`, style(P.white, fill, 'b'), x, w);
  }

  const options = ['ВЕРНУТЬСЯ В ЛОББИ', 'ВЫЙТИ В МЕНЮ'];
  const barX = 28;
  const barW = 44;
  options.forEach((label, i) => {
    const ry = 21 + i * 2;
    const selected = i === app.resultsIndex;
    if (selected) {
      const sid = style(P.bg, P.accent, 'b');
      c.fill(barX, ry, barW, 1, ' ', sid);
      c.set(barX, ry, '▸', sid);
      c.center(ry, label, sid, barX, barW);
    } else {
      c.center(ry, label, style(P.muted, fill, 'b'), barX, barW);
    }
  });

  c.center(26, '↑ ↓  выбор      ENTER  подтвердить', style(P.muted, fill), x, w);
  c.center(27, 'ESC  выйти в меню', style(P.dim, fill), x, w);
}

function renderMpGame(c, app) {
  renderMpGameBase(c, app);
  if (app.gameState === 'countdown') {
    renderCountdownOverlay(c, app);
    return;
  }
  if (app.gameState === 'playing' && app.startFlashUntil && app.now < app.startFlashUntil) {
    renderStartFlash(c);
  }
  if (app.gameState === 'match_menu') {
    renderMpMatchMenuOverlay(c, app);
    return;
  }
  if (app.gameState === 'mp_wait') {
    renderMpWaitOverlay(c, app);
    return;
  }
  if (app.gameState === 'results') {
    renderMpResultsOverlay(c, app);
  }
}

// ---------------------------------------------------------------------------
// Игровой экран
// ---------------------------------------------------------------------------

function activeCellsMap(game) {
  const map = new Map();
  if (!game || !game.active) return map;
  for (const cell of game.getActiveCells()) {
    if (cell.y >= 0 && cell.y < ROWS && cell.x >= 0 && cell.x < COLS) map.set(`${cell.x},${cell.y}`, game.active.type);
  }
  return map;
}

function queuePreviewShape(type) {
  const shape = SHAPES[type];
  let minR = Infinity;
  let maxR = -1;
  let minC = Infinity;
  let maxC = -1;
  for (let r = 0; r < shape.length; r += 1) {
    for (let col = 0; col < shape[r].length; col += 1) {
      if (shape[r][col]) {
        minR = Math.min(minR, r);
        maxR = Math.max(maxR, r);
        minC = Math.min(minC, col);
        maxC = Math.max(maxC, col);
      }
    }
  }
  const rows = [];
  for (let r = minR; r <= maxR; r += 1) {
    const row = [];
    for (let col = minC; col <= maxC; col += 1) row.push(Boolean(shape[r][col]));
    rows.push(row);
  }
  return rows;
}

function drawPreview(c, type, slotTopY, left, innerWidth, fill) {
  if (!type) return;
  const shape = queuePreviewShape(type);
  const rows = shape.length;
  const cols = shape[0].length;
  const cellW = 2;
  const totalW = cols * cellW;
  const startX = left + Math.floor((innerWidth - totalW) / 2);
  const startY = slotTopY + Math.floor((2 - rows) / 2);
  const sid = style(PIECE_COLORS[type], fill, 'b');
  for (let r = 0; r < rows; r += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (shape[r][col]) c.text(startX + col * cellW, startY + r, '██', sid);
    }
  }
}

function drawBoardCells(c, app, game, settings, innerX, innerY) {
  const activeMap = activeCellsMap(game);
  const ghostMap = new Map();
  if (settings.ghost && game.active && game.phase === 'playing') {
    for (const cell of game.getGhostCells()) {
      if (cell.y >= 0 && cell.y < ROWS && cell.x >= 0 && cell.x < COLS) ghostMap.set(`${cell.x},${cell.y}`, game.active.type);
    }
  }

  const trailMap = new Map();
  if (app.trail && app.now < app.trail.until) {
    for (const cell of app.trail.cells) {
      if (cell.y >= 0 && cell.y < ROWS && cell.x >= 0 && cell.x < COLS) trailMap.set(`${cell.x},${cell.y}`, cell.color);
    }
  }

  const clearing = new Set(game.phase === 'clearing' ? game.clearingRows : []);
  const flashOn = Math.floor((app.now || 0) / 55) % 2 === 0;

  for (let r = 0; r < ROWS; r += 1) {
    for (let col = 0; col < COLS; col += 1) {
      const x = innerX + col * 2;
      const y = innerY + r;
      const key = `${col},${r}`;

      if (clearing.has(r)) {
        c.text(x, y, '  ', style(P.bg, flashOn ? P.white : [140, 170, 220], 'b'));
        continue;
      }

      const activeType = activeMap.get(key);
      if (activeType) {
        c.text(x, y, '██', style(PIECE_COLORS[activeType], P.boardBg, 'b'));
        continue;
      }

      const lockedType = game.board[r][col];
      if (lockedType) {
        c.text(x, y, '██', style(PIECE_COLORS[lockedType], P.boardBg, ''));
        continue;
      }

      const ghostType = ghostMap.get(key);
      if (ghostType) {
        const ghostColor = mix(PIECE_COLORS[ghostType], P.boardBg, 0.62);
        c.text(x, y, '▒▒', style(ghostColor, P.boardBg, 'b'));
        continue;
      }

      const trailColor = trailMap.get(key);
      if (trailColor) {
        c.text(x, y, '▒▒', style(mix(trailColor, P.boardBg, 0.35), P.boardBg, 'b'));
        continue;
      }

      if (settings.grid) {
        c.text(x, y, ' ·', style(P.gridDot, P.boardBg));
      } else {
        c.text(x, y, '  ', style(P.text, P.boardBg));
      }
    }
  }
}

function drawAudioSegments(c, app, fill, xRight, y) {
  const settings = app.settings;
  const segments = [
    ['♪ ', settings.music ? style(P.cyan, fill, 'b') : style(P.dim, fill)],
    [settings.music ? 'вкл' : 'выкл', settings.music ? style(P.muted, fill) : style(P.dim, fill)],
    ['  ● ', settings.sfx ? style(P.orange, fill, 'b') : style(P.dim, fill)],
    [settings.sfx ? 'вкл' : 'выкл', settings.sfx ? style(P.muted, fill) : style(P.dim, fill)],
    [`  ${settings.volume}%`, style(P.dim, fill)],
  ];
  rightSegments(c, xRight, y, segments);
}

function renderGameBase(c, app) {
  const game = app.game;
  const settings = app.settings;
  const diff = game.difficulty;
  const cfg = game.config;
  const mode = game.mode;
  const diffColor = DIFF_COLORS[diff];
  const modeColor = MODE_COLORS[mode];

  c.clear(style(P.text, P.bg));

  // Верхняя строка.
  drawMiniLogo(c, 4, 1);
  c.text(17, 1, '· 8-БИТ', style(P.dim, P.bg));

  const targetTitle = mode === 'classic' ? 'ЦЕЛЬ 1000' : 'БЕЗ ФИНИША';
  centerSegments(c, 1, [
    [MODES[mode].upper, style(modeColor, P.bg, 'b')],
    ['  ·  ', style(P.dim, P.bg)],
    [targetTitle, style(mode === 'classic' ? P.gold : P.purple, P.bg, 'b')],
    ['  ·  ', style(P.dim, P.bg)],
    [cfg.upper, style(diffColor, P.bg, 'b')],
  ]);

  drawAudioSegments(c, app, P.bg, 95, 1);
  c.hline(4, 2, 92, '─', style(P.headerLine, P.bg));

  // Панели.
  drawPanel(c, 4, 4, 30, 22, { fill: P.panel });
  drawPanel(c, 62, 4, 34, 22, { fill: P.panel });

  // --- Поле ---
  const boardFill = style(P.text, P.boardBg);
  c.box(37, 4, 22, 22, style(P.boardBorder, P.boardBg, 'b'), boardFill, 'double');
  drawBoardCells(c, app, game, settings, 38, 5);

  // --- Левая панель: счёт, цель, статистика ---
  const lpanelX = 7;
  const lpanelRight = 30;
  const panelSid = P.panel;

  c.text(lpanelX, 5, 'СЧЁТ', style(P.muted, panelSid, 'b'));
  const scoreHot = app.scoreFlashUntil && app.now < app.scoreFlashUntil;
  drawBigNumber(c, game.score, 5, 28, 6, style(scoreHot ? P.gold : P.white, panelSid, 'b'));

  const progress = game.getProgress();
  if (mode === 'classic') {
    c.text(lpanelX, 12, 'ЦЕЛЬ', style(P.muted, panelSid, 'b'));
    c.right(12, lpanelRight, `${fmtInt(CLASSIC_TARGET)} ОЧКОВ`, style(P.gold, panelSid, 'b'));
    const barLen = 24;
    const filled = Math.max(0, Math.min(barLen, Math.round(progress.ratio * barLen)));
    const barColor = progress.ratio >= 0.5 ? P.gold : P.cyan;
    for (let i = 0; i < barLen; i += 1) {
      if (i < filled) c.set(lpanelX + i, 13, '█', style(barColor, panelSid, 'b'));
      else c.set(lpanelX + i, 13, '░', style(P.border, panelSid, 'b'));
    }
    if (progress.remaining > 0) {
      c.text(lpanelX, 14, `ОСТАЛОСЬ ${fmtInt(progress.remaining)}`, style(P.muted, panelSid));
    } else {
      c.text(lpanelX, 14, 'ЦЕЛЬ ДОСТИГНУТА!', style(P.green, panelSid, 'b'));
    }
  } else {
    c.text(lpanelX, 12, 'РЕЖИМ', style(P.muted, panelSid, 'b'));
    c.right(12, lpanelRight, '∞ БЕСКОНЕЧНЫЙ', style(P.purple, panelSid, 'b'));
    const barLen = 24;
    const filled = Math.max(0, Math.min(barLen, Math.round(progress.ratio * barLen)));
    for (let i = 0; i < barLen; i += 1) {
      if (i < filled) c.set(lpanelX + i, 13, '█', style(P.purple, panelSid, 'b'));
      else c.set(lpanelX + i, 13, '░', style(P.border, panelSid, 'b'));
    }
    c.text(lpanelX, 14, `ДО УР. ${game.level + 1}: ${progress.needed} ЛИН.`, style(P.muted, panelSid));
  }

  const stat = (y, label, value, valueColor, bold = true) => {
    c.text(lpanelX, y, label, style(P.muted, panelSid));
    c.right(y, lpanelRight, value, style(valueColor, panelSid, bold ? 'b' : ''));
  };
  stat(16, 'УРОВЕНЬ', String(game.level), P.cyan);
  stat(17, 'ЛИНИИ', fmtInt(game.lines), P.text);
  stat(18, 'ВРЕМЯ', fmtTime(game.elapsed), P.text);
  stat(19, 'СЛОЖНОСТЬ', cfg.name, diffColor);
  stat(21, 'ТЕМП', `${game.gravityMs()} мс`, P.orange);

  if (app.toast && app.now < app.toast.until) {
    c.center(23, truncate(app.toast.text, 26), style(app.toast.color, panelSid, 'b'), 5, 28);
  }
  if (game.combo >= 2) {
    c.center(24, `СЕРИЯ ×${game.combo}`, style(P.orange, panelSid, 'b'), 5, 28);
  }

  // --- Правая панель: следующие фигуры и управление ---
  const rpanelX = 64;
  const rpanelRight = 93;
  c.text(rpanelX, 5, 'СЛЕДУЮЩИЕ', style(P.muted, panelSid, 'b'));
  const previews = game.queue.slice(0, 3);
  const slots = [7, 10, 13];
  previews.forEach((type, i) => drawPreview(c, type, slots[i], 63, 32, P.panel));

  drawHr(c, rpanelX, 15, rpanelRight - rpanelX + 1, P.panel, P.headerLine);
  c.text(rpanelX, 16, 'УПРАВЛЕНИЕ', style(P.muted, P.panel, 'b'));

  const keySid = style(P.cyan, P.panel, 'b');
  const descSid = style(P.muted, P.panel);
  const hints = [
    ['← →', 'двигать'],
    ['↓', 'ускорять падение'],
    ['↑ / X', 'поворот по часовой'],
    ['Z', 'поворот против часовой'],
    ['ПРОБЕЛ', 'мгновенный сброс'],
    ['P / ESC', 'пауза'],
  ];
  hints.forEach(([key, desc], i) => {
    const y = 17 + i;
    c.text(rpanelX, y, key, keySid);
    c.text(72, y, desc, descSid);
  });

  const audioMini = [
    ['♪ ', settings.music ? style(P.cyan, P.panel, 'b') : style(P.dim, P.panel)],
    [settings.music ? 'вкл' : 'выкл', settings.music ? style(P.muted, P.panel) : style(P.dim, P.panel)],
    ['  ● ', settings.sfx ? style(P.orange, P.panel, 'b') : style(P.dim, P.panel)],
    [settings.sfx ? 'вкл' : 'выкл', settings.sfx ? style(P.muted, P.panel) : style(P.dim, P.panel)],
    [`  ${settings.volume}%`, style(P.dim, P.panel)],
  ];
  centerSegments(c, 24, audioMini, 62, 34);

  // Подсказка внизу.
  let tip;
  if (mode === 'classic') {
    tip = 'СОБИРАЙТЕ ЛИНИИ  ·  4 ЛИНИИ СРАЗУ = ТЕТРИС  ·  ЦЕЛЬ 1000 ОЧКОВ';
  } else {
    tip = `БЕСКОНЕЧНЫЙ РЕЖИМ  ·  КАЖДЫЕ ${cfg.linesPerLevel} ЛИНИЙ СКОРОСТЬ РАСТЁТ`;
  }
  c.center(27, tip, style(P.dim, P.bg, 'b'), 0, WIDTH);
}

function renderCountdownOverlay(c, app) {
  c.dimAll(0.42);
  const x = 27;
  const y = 9;
  const w = 46;
  const h = 12;
  drawPanel(c, x, y, w, h, { border: P.accent, fill: P.panelHi, type: 'round' });

  c.center(11, 'ПРИГОТОВЬТЕСЬ', style(P.gold, P.panelHi, 'b'), x, w);
  const remaining = app.countdownRemaining;
  const digit = Math.max(1, Math.min(3, Math.ceil(remaining / COUNTDOWN_STEP_MS)));
  drawCountdownDigit(c, digit, 50, 13, style(P.gold, P.panelHi, 'b'));
  c.center(19, 'Приготовьтесь собирать линии!', style(P.muted, P.panelHi), x, w);
}

function renderStartFlash(c) {
  const x = 41;
  const y = 13;
  const w = 14;
  const h = 3;
  const fill = P.accent;
  c.box(x, y, w, h, style(P.white, fill, 'b'), style(P.bg, fill, 'b'), 'single');
  c.center(14, '★ СТАРТ! ★', style(P.bg, fill, 'b'), x, w);
}

function renderPauseOverlay(c, app) {
  c.dimAll(0.26);
  const x = 26;
  const y = 8;
  const w = 48;
  const h = 15;
  const fill = P.panelHi;
  drawPanel(c, x, y, w, h, { border: P.accent, fill });

  c.center(10, 'ПАУЗА', style(P.gold, fill, 'b'), x, w);
  c.center(11, 'Игра приостановлена', style(P.muted, fill), x, w);

  const options = ['ПРОДОЛЖИТЬ', 'НАЧАТЬ ЗАНОВО', 'ВЫЙТИ В МЕНЮ'];
  const barX = 30;
  const barW = 40;
  options.forEach((label, i) => {
    const ry = 13 + i * 2;
    const selected = i === app.pauseIndex;
    if (selected) {
      const sid = style(P.bg, P.accent, 'b');
      c.fill(barX, ry, barW, 1, ' ', sid);
      c.set(barX, ry, '▸', sid);
      c.center(ry, label, sid, barX, barW);
    } else {
      c.center(ry, label, style(P.muted, fill, 'b'), barX, barW);
    }
  });

  drawHr(c, 31, 19, 38, fill, P.headerLine);
  c.center(20, '↑ ↓  выбор      ENTER  подтвердить', style(P.muted, fill), x, w);
  c.center(21, 'ESC / P  продолжить игру', style(P.dim, fill), x, w);
}

function renderResultsOverlay(c, app) {
  const result = app.result;
  if (!result) return;
  c.dimAll(0.24);
  const win = result.outcome === 'win';
  const x = 18;
  const y = 2;
  const w = 64;
  const h = 26;
  const fill = P.panelHi;
  const accent = win ? P.gold : P.red;
  drawPanel(c, x, y, w, h, { border: accent, fill });

  const title = win ? '★  ПОБЕДА!  ★' : 'ИГРА ОКОНЧЕНА';
  c.center(4, title, style(accent, fill, 'b'), x, w);
  const subtitle = win ? 'Цель 1000 очков достигнута!' : 'Стакан заполнен. В следующий раз получится!';
  c.center(5, subtitle, style(P.muted, fill), x, w);

  drawBigNumber(c, result.score, x + 1, w - 2, 7, style(win ? P.gold : P.white, fill, 'b'));

  const diffColor = DIFF_COLORS[result.difficulty];
  const modeColor = MODE_COLORS[result.mode];
  centerSegments(c, 13, [
    ['ЛИНИИ ', style(P.dim, fill)],
    [String(result.lines), style(P.text, fill, 'b')],
    ['   ·   ', style(P.dim, fill)],
    ['УРОВЕНЬ ', style(P.dim, fill)],
    [String(result.level), style(P.cyan, fill, 'b')],
    ['   ·   ', style(P.dim, fill)],
    ['ВРЕМЯ ', style(P.dim, fill)],
    [fmtTime(result.timeMs), style(P.text, fill, 'b')],
  ], x, w);
  centerSegments(c, 14, [
    ['СЛОЖНОСТЬ ', style(P.dim, fill)],
    [DIFFICULTIES[result.difficulty].name, style(diffColor, fill, 'b')],
    ['   ·   ', style(P.dim, fill)],
    [MODES[result.mode].upper, style(modeColor, fill, 'b')],
  ], x, w);

  if (result.newRecord) {
    c.center(16, '★ НОВЫЙ РЕКОРД! ★', style(P.gold, fill, 'b'), x, w);
  } else if (result.best) {
    c.center(16, `Рекорд: ${fmtInt(result.best.score)} очков`, style(P.muted, fill), x, w);
  }

  const options = ['ИГРАТЬ СНОВА', 'ВЫБРАТЬ РЕЖИМ', 'В МЕНЮ'];
  const barX = 29;
  const barW = 42;
  options.forEach((label, i) => {
    const ry = 18 + i * 2;
    const selected = i === app.resultsIndex;
    if (selected) {
      const sid = style(P.bg, P.accent, 'b');
      c.fill(barX, ry, barW, 1, ' ', sid);
      c.set(barX, ry, '▸', sid);
      c.center(ry, label, sid, barX, barW);
    } else {
      c.center(ry, label, style(P.muted, fill, 'b'), barX, barW);
    }
  });

  c.center(24, '↑ ↓  выбор      ENTER  подтвердить', style(P.muted, fill), x, w);
  c.center(25, 'R  сыграть заново      ESC  в меню', style(P.dim, fill), x, w);
}

function renderGame(c, app) {
  if (app.mpMatch) {
    renderMpGame(c, app);
    return;
  }
  renderGameBase(c, app);

  if (app.gameState === 'countdown') {
    renderCountdownOverlay(c, app);
    return;
  }

  if (app.gameState === 'playing' && app.startFlashUntil && app.now < app.startFlashUntil) {
    renderStartFlash(c);
  }

  if (app.gameState === 'paused') {
    renderPauseOverlay(c, app);
    return;
  }

  if (app.gameState === 'results') {
    renderResultsOverlay(c, app);
  }
}

// ---------------------------------------------------------------------------
// Точка входа для отрисовки
// ---------------------------------------------------------------------------

function renderApp(canvas, app) {
  switch (app.screen) {
    case 'menu':
      renderMenu(canvas, app);
      break;
    case 'difficulty':
      renderDifficulty(canvas, app);
      break;
    case 'mode':
      renderMode(canvas, app);
      break;
    case 'settings':
      renderSettings(canvas, app);
      break;
    case 'records':
      renderRecords(canvas, app);
      break;
    case 'game':
      renderGame(canvas, app);
      break;
    case 'mp_hub':
      renderMpHub(canvas, app);
      break;
    case 'mp_create':
      renderMpCreate(canvas, app);
      break;
    case 'mp_password':
      renderMpPassword(canvas, app);
      break;
    case 'mp_lobby':
      renderMpLobby(canvas, app);
      break;
    default:
      canvas.clear(style(P.text, P.bg));
      break;
  }
}

module.exports = {
  WIDTH,
  HEIGHT,
  P,
  DIFF_COLORS,
  MODE_COLORS,
  COUNTDOWN_STEP_MS,
  START_FLASH_MS,
  TOAST_MS,
  TRACK_MENU_TITLE,
  TRACK_GAME_TITLE,
  renderApp,
  renderMenu,
  renderDifficulty,
  renderMode,
  renderSettings,
  renderRecords,
  renderGame,
  renderMpHub,
  renderMpCreate,
  renderMpPassword,
  renderMpLobby,
  renderMpGame,
  fmtInt,
  fmtTime,
};
