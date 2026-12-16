'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Game,
  makeRng,
  COLS,
  ROWS,
  CLASSIC_TARGET,
  CLEAR_DELAY_MS,
  DIFFICULTIES,
  DIFFICULTY_ORDER,
  PIECE_ORDER,
  PIECE_COLORS,
  ROTATIONS,
} = require('../src/tetris');

function newGame(opts = {}) {
  const game = new Game(Object.assign({ difficulty: 'normal', mode: 'classic', rng: makeRng(42) }, opts));
  game.start();
  game.drainEvents();
  return game;
}

function setActive(game, type, rotation, x, y) {
  game.active = { type, rotation, x, y };
}

function fillRowExcept(game, row, exceptCols, type = 'T') {
  for (let c = 0; c < COLS; c += 1) {
    if (!exceptCols.includes(c)) game.board[row][c] = type;
  }
}

/** Готовит одиночную линию в нижнем ряду и роняет туда горизонтальный I. */
function setupSingleLine(game, cols = [3, 4, 5, 6]) {
  fillRowExcept(game, ROWS - 1, cols);
  setActive(game, 'I', 0, cols[0], ROWS - 2);
}

test('константы и классическая цветовая схема', () => {
  assert.equal(COLS, 10);
  assert.equal(ROWS, 20);
  assert.equal(CLASSIC_TARGET, 1000);
  assert.deepEqual([...PIECE_ORDER], ['I', 'O', 'T', 'S', 'Z', 'J', 'L']);
  for (const type of PIECE_ORDER) {
    assert.equal(PIECE_COLORS[type].length, 3);
  }
  // Голубой I, жёлтый O, фиолетовый T, зелёный S, красный Z, синий J, оранжевый L.
  assert.ok(PIECE_COLORS.I[1] > 200 && PIECE_COLORS.I[2] > 200 && PIECE_COLORS.I[0] < 50);
  assert.ok(PIECE_COLORS.O[0] > 200 && PIECE_COLORS.O[1] > 200 && PIECE_COLORS.O[2] < 50);
  assert.ok(PIECE_COLORS.T[0] > 120 && PIECE_COLORS.T[2] > 200);
  assert.ok(PIECE_COLORS.S[1] > 200 && PIECE_COLORS.S[0] < 50);
  assert.ok(PIECE_COLORS.Z[0] > 200 && PIECE_COLORS.Z[1] < 80);
  assert.ok(PIECE_COLORS.J[2] > 200 && PIECE_COLORS.J[0] < 80);
  assert.ok(PIECE_COLORS.L[0] > 200 && PIECE_COLORS.L[1] > 120 && PIECE_COLORS.L[2] < 80);
});

test('баланс сложностей: три уровня, скорость и ускорение по возрастанию', () => {
  assert.deepEqual(DIFFICULTY_ORDER, ['easy', 'normal', 'hard']);
  const easy = DIFFICULTIES.easy;
  const normal = DIFFICULTIES.normal;
  const hard = DIFFICULTIES.hard;

  assert.ok(easy.gravityMs > normal.gravityMs && normal.gravityMs > hard.gravityMs);
  assert.ok(easy.speedFactor > normal.speedFactor && normal.speedFactor > hard.speedFactor);
  assert.ok(easy.linesPerLevel > normal.linesPerLevel && normal.linesPerLevel > hard.linesPerLevel);
  assert.ok(easy.lockDelayMs > normal.lockDelayMs && normal.lockDelayMs > hard.lockDelayMs);

  assert.equal(easy.gravityMs, 850);
  assert.equal(normal.gravityMs, 600);
  assert.equal(hard.gravityMs, 380);
  assert.equal(easy.linesPerLevel, 12);
  assert.equal(normal.linesPerLevel, 10);
  assert.equal(hard.linesPerLevel, 8);
  assert.equal(easy.lockDelayMs, 650);
  assert.equal(normal.lockDelayMs, 500);
  assert.equal(hard.lockDelayMs, 350);

  const game = newGame({ difficulty: 'normal' });
  assert.equal(game.gravityMs(1), 600);
  assert.equal(game.gravityMs(2), 492);
  assert.equal(game.gravityMs(3), 403);
  assert.equal(game.gravityMs(100), normal.minGravityMs);
});

test('7-bag: каждая семёрка содержит все фигуры ровно по разу', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const game = new Game({ rng: makeRng(seed) });
    // Конструктор уже взял 4 фигуры для стартовой очереди; начинаем с чистого мешка.
    game.bag = [];
    game.queue = [];
    for (let bagIndex = 0; bagIndex < 5; bagIndex += 1) {
      const bag = [];
      for (let i = 0; i < 7; i += 1) bag.push(game.takeFromBag());
      assert.deepEqual(bag.slice().sort(), PIECE_ORDER.slice().sort());
    }
  }
});

test('у всех фигур 4 клетки в каждой из 4 ориентаций; O не меняет форму', () => {
  for (const type of PIECE_ORDER) {
    assert.equal(ROTATIONS[type].length, 4);
    for (const matrix of ROTATIONS[type]) {
      const cells = matrix.flat().filter(Boolean).length;
      assert.equal(cells, 4, `${type}: должно быть 4 клетки`);
    }
  }
  assert.deepEqual(ROTATIONS.O[0], ROTATIONS.O[1]);
  assert.deepEqual(ROTATIONS.T[0], [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ]);
});

test('старт: все фигуры появляются в допустимых координатах, очередь показывает 3 следующие', () => {
  for (const type of PIECE_ORDER) {
    const game = newGame();
    // Принудительно ставим нужную фигуру первой в очереди.
    game.active = null;
    game.queue.unshift(type);
    const spawned = game.spawnNext();
    assert.equal(spawned, type);
    assert.equal(game.queue.length, 3);
    for (const cell of game.getActiveCells()) {
      assert.ok(cell.x >= 0 && cell.x < COLS);
      assert.ok(cell.y >= -1 && cell.y < ROWS);
    }
  }
});

test('движение по горизонтали упирается в стены', () => {
  const game = newGame();
  setActive(game, 'O', 0, 4, 5);
  assert.equal(game.move(-1), true);
  assert.equal(game.move(1), true);
  // Уводим влево до упора.
  for (let i = 0; i < 20; i += 1) game.move(-1);
  assert.equal(game.active.x, 0);
  assert.equal(game.move(-1), false);
  for (let i = 0; i < 20; i += 1) game.move(1);
  assert.equal(game.active.x, COLS - 2);
  assert.equal(game.move(1), false);
});

test('вращение с отталкиванием от стены (wall kick)', () => {
  const game = newGame();
  // Вертикальный I в крайней правой колонке (x = 7 + 2 = 9).
  setActive(game, 'I', 1, 7, 5);
  assert.ok(game.getActiveCells().every((c) => c.x === 9));
  const ok = game.rotate(1);
  assert.equal(ok, true);
  assert.equal(game.active.rotation, 2);
  assert.equal(game.active.x, 6);
  for (const cell of game.getActiveCells()) {
    assert.ok(cell.x >= 0 && cell.x < COLS);
  }
});

test('вращение против часовой стрелки и четыре поворота возвращают исходную позицию', () => {
  const game = newGame();
  setActive(game, 'T', 0, 3, 5);
  for (let i = 0; i < 4; i += 1) assert.equal(game.rotate(1), true);
  assert.equal(game.active.rotation, 0);
  assert.equal(game.active.x, 3);
  assert.equal(game.active.y, 5);
  assert.equal(game.rotate(-1), true);
  assert.equal(game.active.rotation, 3);
});

test('гравитация: шаг вниз ровно через интервал, затем фиксация через lock delay', () => {
  const game = newGame({ difficulty: 'normal' });
  setActive(game, 'O', 0, 4, 0);
  game.drainEvents();

  game.update(599);
  assert.equal(game.active.y, 0);
  game.update(1);
  assert.equal(game.active.y, 1);
  let events = game.drainEvents();
  assert.deepEqual(events.map((e) => e.type), ['stepDown']);
  assert.equal(events[0].soft, false);

  // Ставим фигуру на дно и проверяем задержку фиксации 500 мс.
  setActive(game, 'O', 0, 4, ROWS - 2);
  game.gravityAcc = 0;
  game.lockTimer = 0;
  game.drainEvents();
  game.update(499);
  assert.ok(game.active);
  assert.equal(game.active.type, 'O');
  game.update(1);
  events = game.drainEvents();
  assert.ok(events.some((e) => e.type === 'lock' && e.piece === 'O'));
  assert.ok(events.some((e) => e.type === 'spawn'));
  assert.notEqual(game.active, null);
});

test('сложность меняет скорость фиксации: лёгкий 650 мс, сложный 350 мс', () => {
  for (const [difficulty, delay] of [['easy', 650], ['hard', 350]]) {
    const game = newGame({ difficulty });
    setActive(game, 'O', 0, 4, ROWS - 2);
    game.gravityAcc = 0;
    game.lockTimer = 0;
    game.update(delay - 1);
    assert.ok(game.active && game.active.type === 'O', `${difficulty}: рано`);
    game.update(1);
    const events = game.drainEvents();
    assert.ok(events.some((e) => e.type === 'lock'), `${difficulty}: фиксация не сработала`);
  }
});

test('мягкий и жёсткий сброс не приносят очков, но жёсткий сброс фиксирует фигуру', () => {
  const game = newGame();
  setActive(game, 'T', 0, 3, 2);
  game.drainEvents();
  assert.equal(game.score, 0);

  assert.equal(game.softDropStep(), true);
  assert.equal(game.active.y, 3);
  assert.equal(game.score, 0);

  const dist = game.hardDrop();
  assert.equal(dist, ROWS - 1 - 3 - 1); // T 3×3: нижняя заполненная строка на y+1
  assert.equal(game.score, 0);
  const events = game.drainEvents();
  const hardDrop = events.find((e) => e.type === 'hardDrop');
  const lock = events.find((e) => e.type === 'lock');
  assert.ok(hardDrop && hardDrop.distance === dist);
  assert.ok(lock && lock.piece === 'T');
  assert.ok(events.some((e) => e.type === 'spawn'));
  assert.equal(game.board[ROWS - 1][3], 'T');
  assert.equal(game.board[ROWS - 1][4], 'T');
  assert.equal(game.board[ROWS - 1][5], 'T');
  assert.equal(game.board[ROWS - 2][4], 'T');
});

test('призрак фигуры опускается до дна и учитывает препятствия', () => {
  const game = newGame();
  setActive(game, 'O', 0, 4, 0);
  assert.equal(game.getGhostY(), ROWS - 2);
  assert.equal(game.getGhostCells().length, 4);
  game.board[ROWS - 1][4] = 'T';
  assert.equal(game.getGhostY(), ROWS - 3);
});

test('одиночная линия: +100 очков, линия исчезает, серия начинается с 1', () => {
  const game = newGame();
  game.drainEvents();
  setupSingleLine(game);
  game.hardDrop();
  let events = game.drainEvents();
  const start = events.find((e) => e.type === 'clearStart');
  assert.ok(start);
  assert.equal(start.count, 1);
  assert.equal(game.phase, 'clearing');
  assert.equal(game.score, 0, 'очки начисляются после анимации очистки');

  game.update(CLEAR_DELAY_MS + 1);
  events = game.drainEvents();
  const end = events.find((e) => e.type === 'clearEnd');
  assert.ok(end);
  assert.equal(end.base, 100);
  assert.equal(end.gained, 100);
  assert.equal(end.combo, 1);
  assert.equal(game.score, 100);
  assert.equal(game.lines, 1);
  assert.equal(game.level, 1);
  assert.equal(game.combo, 1);
  assert.equal(game.phase, 'playing');
  assert.ok(game.active, 'после очистки появляется следующая фигура');
  assert.ok(game.board[ROWS - 1].every((cell) => cell === null));
});

test('двойка, тройка и ТЕТРИС дают 300, 500 и 800 очков на первом уровне', () => {
  const cases = [
    { rows: 2, score: 300 },
    { rows: 3, score: 500 },
    { rows: 4, score: 800 },
  ];
  for (const { rows, score } of cases) {
    const game = newGame();
    // Вертикальный I в колонке 5 (x = 3 + 2) заполняет строки ROWS-rows..ROWS-1.
    const top = ROWS - rows;
    for (let r = top; r < ROWS; r += 1) fillRowExcept(game, r, [5], 'L');
    setActive(game, 'I', 1, 3, top);
    game.drainEvents();
    game.hardDrop();
    let events = game.drainEvents();
    const start = events.find((e) => e.type === 'clearStart');
    assert.ok(start);
    assert.equal(start.count, rows);
    game.update(CLEAR_DELAY_MS + 1);
    events = game.drainEvents();
    const end = events.find((e) => e.type === 'clearEnd');
    assert.ok(end);
    assert.equal(end.gained, score, `${rows} линии`);
    assert.equal(game.score, score);
    assert.equal(game.lines, rows);
    assert.equal(game.phase, 'playing');
  }
});

test('серия: вторая подряд очистка даёт бонус +50×серия×уровень, сброс серии без линии', () => {
  const game = newGame();
  game.drainEvents();

  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  game.drainEvents();
  assert.equal(game.score, 100);
  assert.equal(game.combo, 1);

  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  let events = game.drainEvents();
  let end = events.find((e) => e.type === 'clearEnd');
  assert.equal(end.base, 100);
  assert.equal(end.comboBonus, 50);
  assert.equal(end.gained, 150);
  assert.equal(end.combo, 2);
  assert.equal(game.score, 250);
  assert.equal(game.combo, 2);

  // Фигура без очистки линии сбрасывает серию.
  setActive(game, 'O', 0, 0, ROWS - 2);
  game.hardDrop();
  game.update(10);
  assert.equal(game.combo, 0);
  assert.equal(game.score, 250);

  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  events = game.drainEvents();
  end = events.find((e) => e.type === 'clearEnd');
  assert.equal(end.comboBonus, 0);
  assert.equal(end.gained, 100);
  assert.equal(end.combo, 1);
  assert.equal(game.score, 350);
});

test('уровень растёт каждые 10 линий (Нормальный), следующий клир умножается на новый уровень', () => {
  const game = newGame({ difficulty: 'normal' });
  game.lines = 9;
  game.drainEvents();

  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  let events = game.drainEvents();
  const end = events.find((e) => e.type === 'clearEnd');
  assert.equal(end.base, 100, 'текущий клир считается по старому уровню');
  assert.equal(end.levelUp, true);
  assert.equal(end.level, 2);
  assert.equal(game.level, 2);
  assert.ok(events.some((e) => e.type === 'levelUp' && e.level === 2));

  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  events = game.drainEvents();
  const end2 = events.find((e) => e.type === 'clearEnd');
  assert.equal(end2.base, 200, 'на втором уровне линия стоит 200');
  assert.equal(end2.comboBonus, 100, 'серия ×1 на втором уровне даёт +50×1×2');
  assert.equal(end2.gained, 300);
  assert.equal(game.score, 400);
});

test('порог уровня зависит от сложности: 12 / 10 / 8 линий', () => {
  assert.equal(DIFFICULTIES.easy.linesPerLevel, 12);
  assert.equal(DIFFICULTIES.normal.linesPerLevel, 10);
  assert.equal(DIFFICULTIES.hard.linesPerLevel, 8);

  for (const [difficulty, threshold] of [['easy', 12], ['normal', 10], ['hard', 8]]) {
    const game = newGame({ difficulty });
    game.lines = threshold - 1;
    setupSingleLine(game);
    game.hardDrop();
    game.update(CLEAR_DELAY_MS + 1);
    assert.equal(game.level, 2, `${difficulty}: уровень должен стать 2 на ${threshold}-й линии`);
  }
});

test('классический режим: 1000 очков завершают игру победой', () => {
  const game = newGame({ mode: 'classic' });
  game.score = 900;
  game.drainEvents();
  setupSingleLine(game);
  game.hardDrop();
  let events = game.drainEvents();
  assert.ok(events.some((e) => e.type === 'clearStart'));
  game.update(CLEAR_DELAY_MS + 1);
  events = game.drainEvents();
  assert.equal(game.score, 1000);
  assert.ok(events.some((e) => e.type === 'clearEnd' && e.score === 1000));
  assert.ok(events.some((e) => e.type === 'win'));
  assert.equal(game.phase, 'won');
  assert.equal(game.active, null);
  assert.equal(game.events.length, 0);

  // После победы игра не продолжает спавнить фигуры.
  game.update(5000);
  game.hardDrop();
  assert.equal(game.score, 1000);
  assert.equal(game.phase, 'won');
});

test('бесконечный режим: 1000 очков не завершают игру', () => {
  const game = newGame({ mode: 'endless' });
  game.score = 900;
  game.drainEvents();
  setupSingleLine(game);
  game.hardDrop();
  game.update(CLEAR_DELAY_MS + 1);
  const events = game.drainEvents();
  assert.equal(game.score, 1000);
  assert.ok(!events.some((e) => e.type === 'win'));
  assert.equal(game.phase, 'playing');
  assert.ok(game.active);
  assert.equal(game.target, null);
});

test('прогресс классики и бесконечного режима для интерфейса', () => {
  const classic = newGame({ mode: 'classic' });
  classic.score = 250;
  let progress = classic.getProgress();
  assert.equal(progress.kind, 'goal');
  assert.equal(progress.percent, 25);
  assert.equal(progress.remaining, 750);

  const endless = newGame({ mode: 'endless', difficulty: 'normal' });
  endless.lines = 4;
  progress = endless.getProgress();
  assert.equal(progress.kind, 'level');
  assert.equal(progress.into, 4);
  assert.equal(progress.needed, 6);
  assert.ok(Math.abs(progress.ratio - 0.4) < 1e-9);
});

test('поражение: переполнение при спавне', () => {
  const game = new Game({ mode: 'endless', rng: makeRng(7) });
  for (let r = 0; r < 2; r += 1) {
    for (let c = 0; c < COLS; c += 1) game.board[r][c] = 'Z';
  }
  game.start();
  const events = game.drainEvents();
  assert.equal(game.phase, 'over');
  assert.equal(game.active, null);
  assert.ok(events.some((e) => e.type === 'gameOver' && e.reason === 'blocked'));
});

test('поражение: фиксация с клетками выше поля (lock out)', () => {
  const game = newGame({ mode: 'endless' });
  // T на y = -1: верхняя клетка на y = -1, остальные на y = 0.
  setActive(game, 'T', 0, 3, -1);
  game.drainEvents();
  game.lockPiece();
  const events = game.drainEvents();
  assert.ok(events.some((e) => e.type === 'lock'));
  assert.ok(events.some((e) => e.type === 'gameOver' && e.reason === 'lockout'));
  assert.equal(game.phase, 'over');
  assert.equal(game.board[0][4], 'T');
});

test('поражение: после фиксации без линии следующая фигура не помещается на поле', () => {
  const game = newGame({ mode: 'endless' });
  // Почти заполненный стакан с одним просветом в колонке 0: полных линий нет.
  for (let r = 2; r < ROWS; r += 1) {
    for (let c = 1; c < COLS; c += 1) game.board[r][c] = 'S';
  }
  setActive(game, 'O', 0, 4, 0);
  game.drainEvents();
  game.hardDrop(); // O ложится в ряды 0–1 (колонки 4–5), линия не собирается
  const events = game.drainEvents();
  assert.ok(events.some((e) => e.type === 'lock' && e.piece === 'O'));
  assert.ok(events.some((e) => e.type === 'gameOver' && e.reason === 'blocked'));
  assert.equal(game.phase, 'over');
  assert.equal(game.active, null);
});
