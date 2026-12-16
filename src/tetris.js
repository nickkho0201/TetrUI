'use strict';

/**
 * Чистая игровая логика «Тетриса»: поле, фигуры, вращение, гравитация,
 * блокировка, очистка линий, подсчёт очков и условия победы/поражения.
 * Ничего не знает о терминале, звуке и файлах.
 */

const COLS = 10;
const ROWS = 20;
const CLASSIC_TARGET = 1000;
const CLEAR_DELAY_MS = 170;
const MAX_LOCK_RESETS = 15;

// Очки за линии умножаются на текущий уровень. Дропы очков не приносят:
// цель классики должна достигаться только сбором линий.
const LINE_SCORES = [0, 100, 300, 500, 800];
const COMBO_BONUS = 50; // × номер серии × уровень

const DIFFICULTIES = Object.freeze({
  easy: Object.freeze({
    key: 'easy',
    name: 'Лёгкий',
    upper: 'ЛЁГКИЙ',
    gravityMs: 850,
    linesPerLevel: 12,
    speedFactor: 0.86,
    minGravityMs: 90,
    lockDelayMs: 650,
    speedPips: 4,
  }),
  normal: Object.freeze({
    key: 'normal',
    name: 'Нормальный',
    upper: 'НОРМАЛЬНЫЙ',
    gravityMs: 600,
    linesPerLevel: 10,
    speedFactor: 0.82,
    minGravityMs: 75,
    lockDelayMs: 500,
    speedPips: 7,
  }),
  hard: Object.freeze({
    key: 'hard',
    name: 'Сложный',
    upper: 'СЛОЖНЫЙ',
    gravityMs: 380,
    linesPerLevel: 8,
    speedFactor: 0.80,
    minGravityMs: 55,
    lockDelayMs: 350,
    speedPips: 11,
  }),
});

const DIFFICULTY_ORDER = ['easy', 'normal', 'hard'];
const MODES = Object.freeze({
  classic: Object.freeze({ key: 'classic', name: 'Классический', upper: 'КЛАССИЧЕСКИЙ' }),
  endless: Object.freeze({ key: 'endless', name: 'Бесконечный', upper: 'БЕСКОНЕЧНЫЙ' }),
});

const PIECE_ORDER = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];

// Классическая цветовая схема тетромино (слегка поднятая яркость для тёмного терминала).
const PIECE_COLORS = Object.freeze({
  I: [0, 240, 240], // голубой
  O: [240, 240, 0], // жёлтый
  T: [175, 0, 240], // фиолетовый
  S: [0, 230, 70], // зелёный
  Z: [240, 30, 50], // красный
  J: [30, 70, 245], // синий
  L: [245, 160, 20], // оранжевый
});

const SHAPES = {
  I: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ],
  O: [
    [1, 1],
    [1, 1],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
    [0, 0, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, 0],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ],
};

function rotateMatrixCW(matrix) {
  const rows = matrix.length;
  const cols = matrix[0].length;
  const out = Array.from({ length: cols }, () => Array(rows).fill(0));
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      out[c][rows - 1 - r] = matrix[r][c];
    }
  }
  return out;
}

const ROTATIONS = {};
for (const type of PIECE_ORDER) {
  const rotations = [SHAPES[type]];
  for (let i = 1; i < 4; i += 1) rotations.push(rotateMatrixCW(rotations[i - 1]));
  ROTATIONS[type] = rotations;
}

// Смещения при вращении: сначала простые сдвиги у стены, затем «подъёмы» от пола.
const KICKS = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [-2, 0],
  [2, 0],
  [0, -1],
  [-1, -1],
  [1, -1],
  [0, -2],
];

function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyRow() {
  return Array(COLS).fill(null);
}

class Game {
  constructor({ difficulty = 'normal', mode = 'classic', rng = Math.random } = {}) {
    if (!DIFFICULTIES[difficulty]) throw new Error(`Неизвестная сложность: ${difficulty}`);
    if (!MODES[mode]) throw new Error(`Неизвестный режим: ${mode}`);

    this.difficulty = difficulty;
    this.config = DIFFICULTIES[difficulty];
    this.mode = mode;
    this.target = mode === 'classic' ? CLASSIC_TARGET : null;
    this.rng = rng;

    this.board = Array.from({ length: ROWS }, () => emptyRow());
    this.bag = [];
    this.queue = [];
    this.fillQueue(4);

    this.active = null;
    this.phase = 'ready'; // ready | playing | clearing | won | over

    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.combo = 0; // число подряд идущих фигур с очисткой линий
    this.pieces = 0;
    this.elapsed = 0;

    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.clearingTimer = 0;
    this.clearingRows = [];
    this.pendingClear = null;

    this.events = [];
  }

  // ---------- очередь и генерация ----------

  takeFromBag() {
    if (this.bag.length === 0) {
      const bag = PIECE_ORDER.slice();
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.rng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      this.bag = bag;
    }
    return this.bag.pop();
  }

  fillQueue(size = 3) {
    while (this.queue.length < size) this.queue.push(this.takeFromBag());
  }

  // ---------- события ----------

  emit(event) {
    this.events.push(event);
  }

  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  // ---------- старт и спавн ----------

  start() {
    if (this.phase !== 'ready') return false;
    this.phase = 'playing';
    this.spawnNext();
    return true;
  }

  spawnNext() {
    const type = this.queue.shift();
    this.fillQueue(3);
    const matrix = ROTATIONS[type][0];
    const x = Math.floor((COLS - matrix[0].length) / 2);
    const y = type === 'I' ? -1 : 0;

    this.active = { type, rotation: 0, x, y };
    this.pieces += 1;
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;

    if (this.collides(matrix, x, y)) {
      this.active = null;
      this.phase = 'over';
      this.emit({ type: 'gameOver', reason: 'blocked' });
      return null;
    }

    this.emit({ type: 'spawn', piece: type });
    return type;
  }

  // ---------- геометрия ----------

  get matrix() {
    if (!this.active) return null;
    return ROTATIONS[this.active.type][this.active.rotation];
  }

  collides(matrix, px, py) {
    for (let r = 0; r < matrix.length; r += 1) {
      for (let c = 0; c < matrix[r].length; c += 1) {
        if (!matrix[r][c]) continue;
        const bx = px + c;
        const by = py + r;
        if (bx < 0 || bx >= COLS || by >= ROWS) return true;
        // Клетки выше поля разрешены: фигура может «висеть» над стаканом.
        if (by >= 0 && this.board[by][bx]) return true;
      }
    }
    return false;
  }

  getActiveCells(px = this.active.x, py = this.active.y, matrix = this.matrix) {
    const cells = [];
    if (!this.active) return cells;
    for (let r = 0; r < matrix.length; r += 1) {
      for (let c = 0; c < matrix[r].length; c += 1) {
        if (matrix[r][c]) cells.push({ x: px + c, y: py + r });
      }
    }
    return cells;
  }

  isGrounded() {
    if (!this.active) return false;
    return this.collides(this.matrix, this.active.x, this.active.y + 1);
  }

  getGhostY() {
    if (!this.active) return null;
    let y = this.active.y;
    while (!this.collides(this.matrix, this.active.x, y + 1)) y += 1;
    return y;
  }

  getGhostCells() {
    if (!this.active) return [];
    const y = this.getGhostY();
    return this.getActiveCells(this.active.x, y, this.matrix);
  }

  // ---------- управление ----------

  resetLockAfterAction() {
    if (!this.isGrounded()) return;
    if (this.lockResets < MAX_LOCK_RESETS) {
      this.lockTimer = 0;
      this.lockResets += 1;
    }
  }

  move(dx) {
    if (this.phase !== 'playing' || !this.active) return false;
    if (this.collides(this.matrix, this.active.x + dx, this.active.y)) return false;
    this.active.x += dx;
    this.resetLockAfterAction();
    this.emit({ type: 'move', dx, piece: this.active.type });
    return true;
  }

  rotate(dir = 1) {
    if (this.phase !== 'playing' || !this.active) return false;
    const step = dir < 0 ? 3 : 1;
    const nextRotation = (this.active.rotation + step) % 4;
    const nextMatrix = ROTATIONS[this.active.type][nextRotation];
    for (const [dx, dy] of KICKS) {
      const nx = this.active.x + dx;
      const ny = this.active.y + dy;
      if (!this.collides(nextMatrix, nx, ny)) {
        this.active.rotation = nextRotation;
        this.active.x = nx;
        this.active.y = ny;
        this.resetLockAfterAction();
        this.emit({ type: 'rotate', dir: dir < 0 ? -1 : 1, piece: this.active.type });
        return true;
      }
    }
    return false;
  }

  softDropStep() {
    if (this.phase !== 'playing' || !this.active) return false;
    if (this.collides(this.matrix, this.active.x, this.active.y + 1)) return false;
    this.active.y += 1;
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.emit({ type: 'stepDown', soft: true, piece: this.active.type });
    return true;
  }

  hardDrop() {
    if (this.phase !== 'playing' || !this.active) return 0;
    const startCells = this.getActiveCells();
    const startY = this.active.y;
    let dist = 0;
    while (!this.collides(this.matrix, this.active.x, this.active.y + 1)) {
      this.active.y += 1;
      dist += 1;
    }
    const trail = [];
    if (dist > 0) {
      for (const cell of startCells) {
        for (let k = 1; k <= dist; k += 1) {
          const y = cell.y + k;
          if (y >= 0 && y < ROWS) trail.push({ x: cell.x, y });
        }
      }
    }
    this.emit({
      type: 'hardDrop',
      distance: dist,
      trail,
      piece: this.active.type,
      fromY: startY,
      toY: this.active.y,
    });
    this.lockPiece();
    return dist;
  }

  // ---------- гравитация и фиксация ----------

  gravityMs(level = this.level) {
    const cfg = this.config;
    return Math.max(cfg.minGravityMs, Math.round(cfg.gravityMs * Math.pow(cfg.speedFactor, level - 1)));
  }

  update(dt) {
    if (!(dt > 0)) return;

    if (this.phase === 'clearing') {
      this.elapsed += dt;
      this.clearingTimer -= dt;
      if (this.clearingTimer <= 0) this.finishClear();
      return;
    }

    if (this.phase !== 'playing' || !this.active) return;

    this.elapsed += dt;
    const interval = this.gravityMs();
    this.gravityAcc += dt;

    let guard = 0;
    while (this.gravityAcc >= interval && this.phase === 'playing' && this.active && guard < 40) {
      guard += 1;
      if (this.collides(this.matrix, this.active.x, this.active.y + 1)) {
        this.gravityAcc = interval; // не копим «долг» под застрявшей фигурой
        break;
      }
      this.gravityAcc -= interval;
      this.active.y += 1;
      this.lockTimer = 0;
      this.lockResets = 0;
      this.emit({ type: 'stepDown', soft: false, piece: this.active.type });
    }

    if (this.phase !== 'playing' || !this.active) return;

    if (this.collides(this.matrix, this.active.x, this.active.y + 1)) {
      this.lockTimer += dt;
      if (this.lockTimer >= this.config.lockDelayMs) this.lockPiece();
    } else {
      this.lockTimer = 0;
    }
  }

  lockPiece() {
    if (!this.active) return;
    const piece = this.active.type;
    const cells = this.getActiveCells();
    const hasCellsAbove = cells.some((c) => c.y < 0);

    for (const cell of cells) {
      if (cell.y >= 0 && cell.y < ROWS && cell.x >= 0 && cell.x < COLS) {
        this.board[cell.y][cell.x] = piece;
      }
    }

    this.active = null;
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.emit({ type: 'lock', piece, cells });

    if (hasCellsAbove) {
      this.combo = 0;
      this.phase = 'over';
      this.emit({ type: 'gameOver', reason: 'lockout' });
      return;
    }

    const fullRows = [];
    for (let r = 0; r < ROWS; r += 1) {
      if (this.board[r].every((cell) => cell !== null)) fullRows.push(r);
    }

    if (fullRows.length > 0) {
      const count = fullRows.length;
      const prevCombo = this.combo;
      const base = LINE_SCORES[count] * this.level;
      const comboBonus = prevCombo > 0 ? COMBO_BONUS * prevCombo * this.level : 0;
      this.pendingClear = {
        rows: fullRows,
        count,
        base,
        comboBonus,
        gained: base + comboBonus,
        combo: prevCombo + 1,
      };
      this.phase = 'clearing';
      this.clearingTimer = CLEAR_DELAY_MS;
      this.clearingRows = fullRows.slice();
      this.emit({ type: 'clearStart', rows: fullRows.slice(), count, tetris: count === 4 });
    } else {
      this.combo = 0;
      this.afterLock();
    }
  }

  afterLock() {
    if (this.mode === 'classic' && this.score >= this.target) {
      this.phase = 'won';
      this.emit({ type: 'win', score: this.score });
      return;
    }
    this.spawnNext();
  }

  finishClear() {
    const pending = this.pendingClear;
    this.pendingClear = null;
    if (!pending) return;

    const removed = new Set(pending.rows);
    const remaining = this.board.filter((_, index) => !removed.has(index));
    while (remaining.length < ROWS) remaining.unshift(emptyRow());
    this.board = remaining;

    this.score += pending.gained;
    this.lines += pending.count;
    this.combo = pending.combo;

    const newLevel = 1 + Math.floor(this.lines / this.config.linesPerLevel);
    const levelUp = newLevel > this.level;
    if (levelUp) this.level = newLevel;

    this.clearingRows = [];
    this.clearingTimer = 0;
    this.phase = 'playing';

    this.emit({
      type: 'clearEnd',
      rows: pending.rows.slice(),
      count: pending.count,
      base: pending.base,
      comboBonus: pending.comboBonus,
      gained: pending.gained,
      combo: pending.combo,
      levelUp,
      score: this.score,
      lines: this.lines,
      level: this.level,
    });

    if (levelUp) this.emit({ type: 'levelUp', level: this.level });

    if (this.mode === 'classic' && this.score >= this.target) {
      this.phase = 'won';
      this.emit({ type: 'win', score: this.score });
      return;
    }

    this.spawnNext();
  }

  // ---------- вспомогательное для интерфейса ----------

  getProgress() {
    if (this.mode === 'classic') {
      return {
        kind: 'goal',
        ratio: Math.max(0, Math.min(1, this.score / this.target)),
        percent: Math.max(0, Math.min(100, Math.floor((this.score / this.target) * 100))),
        remaining: Math.max(0, this.target - this.score),
      };
    }
    const into = this.lines % this.config.linesPerLevel;
    return {
      kind: 'level',
      ratio: into / this.config.linesPerLevel,
      into,
      needed: this.config.linesPerLevel - into,
      percent: Math.floor((into / this.config.linesPerLevel) * 100),
      remaining: this.config.linesPerLevel - into,
    };
  }
}

module.exports = {
  COLS,
  ROWS,
  CLASSIC_TARGET,
  CLEAR_DELAY_MS,
  MAX_LOCK_RESETS,
  LINE_SCORES,
  COMBO_BONUS,
  DIFFICULTIES,
  DIFFICULTY_ORDER,
  MODES,
  PIECE_ORDER,
  PIECE_COLORS,
  SHAPES,
  ROTATIONS,
  KICKS,
  Game,
  makeRng,
  rotateMatrixCW,
};
