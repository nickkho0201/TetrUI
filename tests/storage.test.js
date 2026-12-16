'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tetris-tui-storage-'));
process.env.TETRIS_DATA_DIR = tempDir;

const storage = require('../src/storage');

test.after(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (error) {
    // ignore
  }
});

test.beforeEach(() => {
  for (const file of fs.readdirSync(tempDir)) {
    fs.unlinkSync(path.join(tempDir, file));
  }
});

test('настройки по умолчанию при отсутствии файла', () => {
  const settings = storage.loadSettings();
  assert.deepEqual(settings, {
    music: true,
    sfx: true,
    volume: 70,
    ghost: true,
    grid: true,
    repeatDelay: 170,
    difficulty: 'normal',
    nickname: 'Игрок',
  });
});

test('никнейм: сохранение, нормализация и значение по умолчанию', () => {
  assert.equal(storage.loadSettings().nickname, 'Игрок');
  const saved = storage.saveSettings({ music: true, sfx: true, volume: 70, ghost: true, grid: true, difficulty: 'normal', nickname: '  Анна \x00 Петрова  ' });
  assert.equal(saved.nickname, 'Анна Петрова');
  assert.equal(storage.loadSettings().nickname, 'Анна Петрова');
  assert.equal(storage.normalizeNickname(''), 'Игрок');
  assert.equal(storage.normalizeNickname('ОченьДлинныйНикнейм'), 'ОченьДлинныйНикн');
  assert.equal(storage.loadSettings().music, true);
});

test('сохранение и загрузка настроек, нормализация значений', () => {
  const saved = storage.saveSettings({
    music: false,
    sfx: 'yes',
    volume: 68,
    ghost: false,
    grid: true,
    repeatDelay: 234,
    difficulty: 'hard',
    nickname: 'Тестер',
  });
  assert.equal(saved.music, false);
  assert.equal(saved.sfx, true, 'небулево значение заменяется значением по умолчанию');
  assert.equal(saved.volume, 70, 'громкость округляется до шага 5');
  assert.equal(saved.ghost, false);
  assert.equal(saved.grid, true);
  assert.equal(saved.repeatDelay, 230, 'задержка стрелок округляется до шага 10 мс');
  assert.equal(saved.difficulty, 'hard');
  assert.equal(saved.nickname, 'Тестер');

  const loaded = storage.loadSettings();
  assert.deepEqual(loaded, saved);
  assert.ok(fs.existsSync(storage.SETTINGS_FILE));
  assert.ok(fs.existsSync(path.join(tempDir, 'settings.json')));
});

test('битый JSON и неверные значения не роняют загрузку', () => {
  fs.writeFileSync(storage.SETTINGS_FILE, '{ broken json', 'utf8');
  assert.equal(storage.loadSettings().volume, 70);

  fs.writeFileSync(
    storage.SETTINGS_FILE,
    JSON.stringify({ music: 1, volume: 9999, difficulty: 'nightmare', ghost: null }),
    'utf8',
  );
  const loaded = storage.loadSettings();
  assert.equal(loaded.music, true);
  assert.equal(loaded.volume, 100);
  assert.equal(loaded.difficulty, 'normal');
  assert.equal(loaded.ghost, true);
  assert.equal(loaded.nickname, 'Игрок');
  assert.equal(loaded.repeatDelay, 170);

  fs.writeFileSync(
    storage.SETTINGS_FILE,
    JSON.stringify({ repeatDelay: 5000 }),
    'utf8',
  );
  assert.equal(storage.loadSettings().repeatDelay, 1000);
});

test('clampVolume: шаг 5, диапазон 0..100', () => {
  assert.equal(storage.clampVolume(-10), 0);
  assert.equal(storage.clampVolume(0), 0);
  assert.equal(storage.clampVolume(3), 5);
  assert.equal(storage.clampVolume(72), 70);
  assert.equal(storage.clampVolume(73), 75);
  assert.equal(storage.clampVolume(100), 100);
  assert.equal(storage.clampVolume(250), 100);
  assert.equal(storage.clampVolume('abc'), 70);
});

test('clampRepeatDelay: шаг 10 мс, диапазон 0..1000', () => {
  assert.equal(storage.clampRepeatDelay(-50), 0);
  assert.equal(storage.clampRepeatDelay(0), 0);
  assert.equal(storage.clampRepeatDelay(3), 0);
  assert.equal(storage.clampRepeatDelay(6), 10);
  assert.equal(storage.clampRepeatDelay(174), 170);
  assert.equal(storage.clampRepeatDelay(250), 250);
  assert.equal(storage.clampRepeatDelay(9999), 1000);
  assert.equal(storage.clampRepeatDelay('abc'), 170);
  assert.equal(storage.clampRepeatDelay(undefined), 170);
});

test('пустая и повреждённая таблица рекордов', () => {
  const empty = storage.loadScores();
  assert.equal(empty.easy.classic, null);
  assert.equal(empty.normal.endless, null);
  assert.equal(empty.hard.classic, null);

  fs.writeFileSync(storage.SCORES_FILE, '[1,2,3]', 'utf8');
  const broken = storage.loadScores();
  assert.equal(broken.hard.endless, null);

  fs.writeFileSync(
    storage.SCORES_FILE,
    JSON.stringify({ easy: { classic: { score: -5 }, endless: { score: 120, lines: 3, level: 1, timeMs: 5000, date: 'x' } } }),
    'utf8',
  );
  const partial = storage.loadScores();
  assert.equal(partial.easy.classic, null, 'отрицательный счёт не рекорд');
  assert.equal(partial.easy.endless.score, 120);
  assert.equal(partial.normal.classic, null);
});

test('recordResult: первый результат, улучшение, отсутствие ухудшения, рекорд по времени', () => {
  const first = storage.recordResult('endless', 'normal', { score: 500, lines: 4, level: 1, timeMs: 30_000 });
  assert.equal(first.newRecord, true);
  assert.equal(first.best.score, 500);
  assert.ok(first.best.date);

  const worse = storage.recordResult('endless', 'normal', { score: 400, lines: 3, level: 1, timeMs: 25_000 });
  assert.equal(worse.newRecord, false);
  assert.equal(worse.best.score, 500);

  const equalSlower = storage.recordResult('endless', 'normal', { score: 500, lines: 5, level: 1, timeMs: 40_000 });
  assert.equal(equalSlower.newRecord, false);

  const equalFaster = storage.recordResult('endless', 'normal', { score: 500, lines: 5, level: 1, timeMs: 20_000 });
  assert.equal(equalFaster.newRecord, true);
  assert.equal(equalFaster.best.timeMs, 20_000);

  const better = storage.recordResult('endless', 'normal', { score: 900, lines: 8, level: 2, timeMs: 55_000 });
  assert.equal(better.newRecord, true);
  assert.equal(better.best.score, 900);
  assert.equal(storage.getBest('endless', 'normal').score, 900);

  // Другая сложность и другой режим хранятся отдельно.
  assert.equal(storage.getBest('endless', 'hard'), null);
  assert.equal(storage.getBest('classic', 'normal'), null);
  const classic = storage.recordResult('classic', 'normal', { score: 1600, lines: 12, level: 2, timeMs: 80_000 });
  assert.equal(classic.newRecord, true);
  assert.equal(storage.getBest('endless', 'normal').score, 900);
  assert.equal(storage.getBest('classic', 'normal').score, 1600);
});

test('recordResult: нулевой счёт не сохраняется; неизвестные режимы игнорируются', () => {
  const zeroEndless = storage.recordResult('endless', 'easy', { score: 0, lines: 0, level: 1, timeMs: 1000 });
  assert.equal(zeroEndless.newRecord, false);
  assert.equal(zeroEndless.best, null);
  assert.equal(storage.getBest('endless', 'easy'), null);

  const unknownMode = storage.recordResult('marathon', 'easy', { score: 100, lines: 1, level: 1, timeMs: 1000 });
  assert.equal(unknownMode.newRecord, false);

  const unknownDifficulty = storage.recordResult('classic', 'insane', { score: 100, lines: 1, level: 1, timeMs: 1000 });
  assert.equal(unknownDifficulty.newRecord, false);
});

test('файл рекордов сохраняется в data-каталог и читается заново', () => {
  storage.recordResult('classic', 'hard', { score: 1200, lines: 8, level: 2, timeMs: 42_000 });
  assert.ok(fs.existsSync(path.join(tempDir, 'scores.json')));
  const raw = JSON.parse(fs.readFileSync(path.join(tempDir, 'scores.json'), 'utf8'));
  assert.equal(raw.hard.classic.score, 1200);
  const reloaded = storage.loadScores();
  assert.equal(reloaded.hard.classic.score, 1200);
});
