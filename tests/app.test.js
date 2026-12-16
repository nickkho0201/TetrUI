'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tetris-tui-app-'));
process.env.TETRIS_DATA_DIR = tempDir;

const { App } = require('../src/main');
const storage = require('../src/storage');

test.after(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (error) {
    // ignore
  }
});

test.beforeEach(() => {
  for (const file of fs.readdirSync(tempDir)) fs.unlinkSync(path.join(tempDir, file));
});

function makeApp(extra = {}) {
  const sfx = [];
  const music = [];
  const audio = {
    applyMusic(settings, track, duck) {
      music.push({ music: settings.music, track, duck, volume: settings.volume });
    },
    sfx(name, gain) {
      sfx.push({ name, gain });
    },
    dispose() {},
  };
  const terminal = {
    cols: 120,
    rows: 30,
    invalidate() {},
    updateSize() {},
    render() {},
    renderNotice() {},
  };
  const app = new App(Object.assign({ audio, terminal }, extra));
  app.running = true;
  app.render = () => {};
  app.sfxLog = sfx;
  app.musicLog = music;
  return app;
}

function press(app, name, ch = '') {
  // Сбрасываем защиты от автоповтора, чтобы каждое тестовое нажатие было «новым».
  app.lastNavAt = 0;
  app.lastConfirmAt = 0;
  app.onKey(name, ch);
}

function startPlaying(app, mode = 'classic') {
  press(app, 'enter'); // меню: ИГРАТЬ
  if (mode === 'endless') press(app, 'right');
  press(app, 'enter'); // режим: начать
  assert.equal(app.gameState, 'countdown');
  app.beginPlaying();
  assert.equal(app.gameState, 'playing');
}

test('главное меню: навигация по кругу и открытие экранов', () => {
  const app = makeApp();
  assert.equal(app.screen, 'menu');
  press(app, 'up');
  assert.equal(app.menuIndex, 5);
  press(app, 'down');
  assert.equal(app.menuIndex, 0);

  press(app, 'down');
  assert.equal(app.menuIndex, 1);
  press(app, 'enter');
  assert.equal(app.screen, 'difficulty');

  press(app, 'escape');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 1);

  press(app, 'up');
  press(app, 'enter');
  assert.equal(app.screen, 'mode');

  press(app, 'escape');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 0);
  press(app, 'down');
  press(app, 'down'); // РЕКОРДЫ
  assert.equal(app.menuIndex, 2);
  press(app, 'enter');
  assert.equal(app.screen, 'records');
  press(app, 'escape');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 2);
  press(app, 'down'); // МУЛЬТИПЛЕЕР
  assert.equal(app.menuIndex, 3);
  press(app, 'down'); // НАСТРОЙКИ
  assert.equal(app.menuIndex, 4);
  press(app, 'enter');
  assert.equal(app.screen, 'settings');
  press(app, 'escape');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 4);
});

test('смена сложности из главного меню и с экрана сложности сохраняется', () => {
  const app = makeApp();
  press(app, 'down');
  press(app, 'right');
  assert.equal(app.settings.difficulty, 'hard');
  assert.equal(storage.loadSettings().difficulty, 'hard');

  press(app, 'enter'); // экран сложности
  assert.equal(app.screen, 'difficulty');
  assert.equal(app.difficultyIndex, 2);
  press(app, 'left');
  press(app, 'left');
  assert.equal(app.difficultyIndex, 0);
  // До подтверждения настройка не меняется.
  assert.equal(app.settings.difficulty, 'hard');
  press(app, 'enter');
  assert.equal(app.settings.difficulty, 'easy');
  assert.equal(storage.loadSettings().difficulty, 'easy');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 1);

  // Esc отменяет выбор курсора.
  press(app, 'enter');
  press(app, 'right');
  press(app, 'escape');
  assert.equal(app.settings.difficulty, 'easy');
});

test('выбор режима: классический и бесконечный запускают игру с нужными параметрами', () => {
  const app = makeApp();
  startPlaying(app, 'classic');
  assert.equal(app.screen, 'game');
  assert.equal(app.game.mode, 'classic');
  assert.equal(app.game.difficulty, 'normal');
  assert.equal(app.game.target, 1000);

  // Выход в меню из паузы.
  press(app, 'escape');
  assert.equal(app.gameState, 'paused');
  press(app, 'down');
  press(app, 'down');
  press(app, 'enter');
  assert.equal(app.screen, 'menu');
  assert.equal(app.gameState, null);

  // Бесконечный режим.
  press(app, 'enter');
  press(app, 'right');
  press(app, 'enter');
  assert.equal(app.game.mode, 'endless');
  assert.equal(app.game.target, null);
  assert.equal(app.gameState, 'countdown');
  assert.ok(app.sfxLog.some((s) => s.name === 'countdown'));
});

test('обратный отсчёт: 3-2-1, затем старт и звук появления первой фигуры', () => {
  const app = makeApp();
  press(app, 'enter');
  press(app, 'enter');
  app.sfxLog.length = 0;

  // Имитируем тики по 80 мс (dt в tick ограничен 100 мс), подменяя Date.now.
  let now = Date.now();
  app.lastTickAt = now;
  const originalNow = Date.now;
  try {
    for (let i = 0; i < 20; i += 1) {
      now += 80;
      Date.now = () => now;
      app.lastTickAt = now - 80;
      app.tick();
    }
  } finally {
    Date.now = originalNow;
  }

  assert.equal(app.gameState, 'playing');
  assert.ok(app.game.active);
  assert.ok(app.game.elapsed > 0);
  const countdownBeeps = app.sfxLog.filter((s) => s.name === 'countdown').length;
  assert.equal(countdownBeeps, 2, '«2» и «1» после стартового «3»');
  assert.ok(app.sfxLog.some((s) => s.name === 'go'));
  assert.ok(app.sfxLog.some((s) => s.name === `spawn_${app.game.active.type}`));
});

test('игровые клавиши: движение, поворот, падение и пауза', () => {
  const app = makeApp();
  startPlaying(app);
  const game = app.game;
  game.active = { type: 'T', rotation: 0, x: 3, y: 5 };
  game.drainEvents();
  app.sfxLog.length = 0;
  app.lastNavAt = 0;

  press(app, 'left');
  assert.equal(game.active.x, 2);
  press(app, 'right');
  press(app, 'right');
  assert.equal(game.active.x, 4);
  press(app, 'up');
  assert.equal(game.active.rotation, 1);
  press(app, 'char', 'z');
  assert.equal(game.active.rotation, 0);
  press(app, 'char', 'ч'); // X в русской раскладке
  assert.equal(game.active.rotation, 1);
  press(app, 'char', 'я'); // Z в русской раскладке
  assert.equal(game.active.rotation, 0);

  const yBefore = game.active.y;
  press(app, 'down');
  assert.equal(game.active.y, yBefore + 1);
  assert.ok(app.sfxLog.some((s) => s.name === 'move'));
  assert.ok(app.sfxLog.some((s) => s.name === 'rotate'));
  assert.ok(app.sfxLog.some((s) => s.name === 'drop'));

  // Пауза: P (латиница и кириллица), Esc; игра не обновляется на паузе.
  press(app, 'char', 'p');
  assert.equal(app.gameState, 'paused');
  press(app, 'char', 'з');
  assert.equal(app.gameState, 'playing');
  press(app, 'escape');
  assert.equal(app.gameState, 'paused');
  press(app, 'escape');
  assert.equal(app.gameState, 'playing');
  press(app, 'char', 'p');
  press(app, 'char', 'з');
  assert.equal(app.gameState, 'playing');
});

test('задержка автоповтора стрелок: настройка из settings и удержание клавиши', () => {
  const keyState = new EventEmitter();
  keyState.available = true;
  keyState.dispose = () => {};
  const app = makeApp({ keyState });
  startPlaying(app);
  const game = app.game;
  game.active = { type: 'T', rotation: 0, x: 4, y: 5 };
  game.drainEvents();

  // Настройка применяется к задержке начала автоповтора.
  app.settings.repeatDelay = 200;
  app.commitSettings();
  const now = 50_000;
  app.handleHorizontalKey(-1, now);
  assert.equal(game.active.x, 3, 'первое нажатие двигает фигуру сразу');
  assert.equal(app.moveHold.dir, -1);
  assert.equal(app.moveHold.nextRepeatAt, now + 200);

  // Повторные keydown-события ОС не двигают фигуру сами по себе.
  app.handleHorizontalKey(-1, now + 30);
  assert.equal(game.active.x, 3);

  app.updateMoveRepeat(now + 199);
  assert.equal(game.active.x, 3, 'до истечения задержки повтора нет');
  app.updateMoveRepeat(now + 200);
  assert.equal(game.active.x, 2, 'после задержки начинается автоповтор');
  assert.equal(app.moveHold.nextRepeatAt, now + 250);

  app.updateMoveRepeat(now + 240);
  assert.equal(game.active.x, 2);
  app.updateMoveRepeat(now + 250);
  assert.equal(game.active.x, 1);
  app.updateMoveRepeat(now + 300);
  assert.equal(game.active.x, 0);

  // Отпускание клавиши (событие от KeyHost) останавливает автоповтор.
  app.moveHold.dir = -1;
  keyState.emit('left_up');
  assert.equal(app.moveHold.dir, 0);
  app.updateMoveRepeat(now + 500);
  assert.equal(game.active.x, 0);

  // Новое нажатие снова двигает сразу; смена направления работает.
  app.handleHorizontalKey(1, now + 1000);
  assert.equal(game.active.x, 1);
  assert.equal(app.moveHold.nextRepeatAt, now + 1200);
  keyState.emit('right_up');
  assert.equal(app.moveHold.dir, 0);

  // Нулевая задержка: повтор срабатывает при следующем обновлении.
  app.settings.repeatDelay = 0;
  app.handleHorizontalKey(-1, now + 2000);
  assert.equal(game.active.x, 0);
  assert.equal(app.moveHold.nextRepeatAt, now + 2000);
  app.updateMoveRepeat(now + 2010);
  assert.equal(game.active.x, 0, 'у стены движение не происходит, но таймер продолжает работать');

  // Другие клавиши и пауза сбрасывают удержание.
  app.handleHorizontalKey(1, now + 3000);
  assert.equal(game.active.x, 1);
  app.onKey('char', 'p');
  assert.equal(app.gameState, 'paused');
  assert.equal(app.moveHold.dir, 0);

  // Через onKey: при доступном KeyHost первое нажатие двигает сразу,
  // повторное событие ОС игнорируется, отпускание останавливает автоповтор.
  press(app, 'char', 'p'); // продолжить игру
  assert.equal(app.gameState, 'playing');
  app.settings.repeatDelay = 100;
  app.moveHold.dir = 0;
  press(app, 'left');
  assert.equal(game.active.x, 0);
  const holdNext = app.moveHold.nextRepeatAt;
  assert.equal(holdNext, app.now + 100);
  press(app, 'left');
  assert.equal(game.active.x, 0, 'повтор keydown от ОС не двигает фигуру');
  app.updateMoveRepeat(holdNext);
  assert.equal(game.active.x, 0, 'у стены повтор не двигает, но таймер обновляется');
  assert.equal(app.moveHold.dir, -1);
  keyState.emit('left_up');
  assert.equal(app.moveHold.dir, 0);

  // Без KeyHost поведение прежнее: каждое событие ОС двигает фигуру.
  app.keyState.available = false;
  press(app, 'left');
  assert.equal(app.moveHold.dir, 0);
  game.active.x = 4;
  press(app, 'left');
  assert.equal(game.active.x, 3);
  press(app, 'left');
  assert.equal(game.active.x, 2);
});

test('жёсткий сброс пробелом и защита от повторного пробела', () => {
  const app = makeApp();
  startPlaying(app);
  const game = app.game;
  game.active = { type: 'O', rotation: 0, x: 0, y: 0 };
  game.queue = ['I', 'T', 'S'];
  game.drainEvents();
  app.sfxLog.length = 0;

  const firstPiece = game.active.type;
  app.spaceLastAt = 0;
  app.spaceRepeatActive = false;
  app.spaceHadFirst = false;
  press(app, 'space');
  assert.ok(app.sfxLog.some((s) => s.name === 'harddrop'));
  assert.ok(app.sfxLog.some((s) => s.name === 'lock'));
  assert.notEqual(game.active.type, firstPiece);
  assert.equal(game.board[19][0], 'O');

  // Второй пробел почти сразу считается автоповтором и не роняет следующую фигуру.
  const activeBefore = game.active.type;
  const yBefore = game.active.y;
  app.spaceLastAt = Date.now() - 20;
  app.lastConfirmAt = 0;
  app.onKey('space');
  assert.equal(game.active.type, activeBefore);
  assert.equal(game.active.y, yBefore);

  // После паузы больше 180 мс пробел снова работает.
  app.spaceLastAt = Date.now() - 500;
  app.onKey('space');
  assert.notEqual(game.active.type, activeBefore);
});

test('пауза: меню не реагирует на пробел, Enter выбирает пункт', () => {
  const app = makeApp();
  startPlaying(app);
  press(app, 'escape');
  assert.equal(app.gameState, 'paused');
  press(app, 'down');
  assert.equal(app.pauseIndex, 1);
  press(app, 'space'); // не должен запускать «Начать заново»
  assert.equal(app.gameState, 'paused');
  assert.equal(app.pauseIndex, 1);
  press(app, 'enter');
  assert.equal(app.gameState, 'countdown');
  assert.equal(app.game.mode, 'classic');
});

test('завершение партии: рекорд, экран итогов и защита от случайного пробела', () => {
  const app = makeApp();
  startPlaying(app, 'endless');
  const game = app.game;
  game.score = 750;
  game.lines = 6;
  game.level = 1;
  game.elapsed = 42_000;
  app.musicLog.length = 0;

  app.finishGame('over');
  assert.equal(app.gameState, 'results');
  assert.equal(app.result.outcome, 'over');
  assert.equal(app.result.score, 750);
  assert.equal(app.result.newRecord, true);
  assert.equal(app.result.best.score, 750);
  assert.equal(app.resultsIndex, 0);
  assert.equal(storage.getBest('endless', 'normal').score, 750);
  assert.ok(app.musicLog.some((m) => m.track === 'music_menu'), 'после финиша звучит тема меню');
  assert.ok(app.sfxLog.some((s) => s.name === 'gameover'));

  // Пробел — игровая клавиша; его «хвост» не должен перезапускать партию.
  app.lastConfirmAt = 0;
  app.onKey('space');
  assert.equal(app.gameState, 'results');
  assert.equal(app.game.score, 750);

  // R перезапускает тот же режим.
  press(app, 'char', 'r');
  assert.equal(app.gameState, 'countdown');
  assert.equal(app.game.mode, 'endless');
  app.beginPlaying();
  assert.equal(app.gameState, 'playing');

  // Вторая партия с меньшим счётом не ухудшает рекорд.
  app.game.score = 100;
  app.finishGame('over');
  assert.equal(app.result.newRecord, false);
  assert.equal(app.result.best.score, 750);
  assert.equal(storage.getBest('endless', 'normal').score, 750);
});

test('экран итогов: выбор режима и выход в меню по Enter', () => {
  const app = makeApp();
  startPlaying(app, 'classic');
  app.game.score = 1200;
  app.game.lines = 8;
  app.finishGame('over');

  press(app, 'down');
  assert.equal(app.resultsIndex, 1);
  press(app, 'enter'); // ВЫБРАТЬ РЕЖИМ
  assert.equal(app.screen, 'mode');
  assert.equal(app.modeIndex, 0);
  assert.equal(app.gameState, null);

  press(app, 'right');
  press(app, 'enter');
  assert.equal(app.gameState, 'countdown');
  app.beginPlaying();
  app.finishGame('over');
  press(app, 'down');
  press(app, 'down');
  assert.equal(app.resultsIndex, 2);
  press(app, 'enter'); // В МЕНЮ
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 0);
  assert.equal(app.gameState, null);
});

test('победа в классике: результат win, музыка меню и победа звучит', () => {
  const app = makeApp();
  startPlaying(app, 'classic');
  app.game.score = 1600;
  app.game.lines = 12;
  app.game.level = 2;
  app.sfxLog.length = 0;
  app.finishGame('win');
  assert.equal(app.result.outcome, 'win');
  assert.equal(app.gameState, 'results');
  assert.ok(app.sfxLog.some((s) => s.name === 'victory'));
});

test('настройки: переключатели, громкость, сброс и немедленное сохранение', () => {
  const app = makeApp();
  press(app, 'down'); // СЛОЖНОСТЬ
  press(app, 'up'); // обратно к ИГРАТЬ
  app.menuIndex = 4;
  press(app, 'enter');
  assert.equal(app.screen, 'settings');

  // Музыка: Enter выключает.
  press(app, 'enter');
  assert.equal(app.settings.music, false);
  assert.equal(storage.loadSettings().music, false);
  assert.equal(app.musicLog[app.musicLog.length - 1].music, false);

  // Звуковые эффекты.
  press(app, 'down');
  press(app, 'left');
  assert.equal(app.settings.sfx, false);
  assert.equal(storage.loadSettings().sfx, false);

  // Громкость: влево/вправо шагами по 5, Enter — mute/unmute.
  press(app, 'down');
  press(app, 'left');
  assert.equal(app.settings.volume, 65);
  press(app, 'right');
  press(app, 'right');
  assert.equal(app.settings.volume, 75);
  press(app, 'enter');
  assert.equal(app.settings.volume, 0);
  press(app, 'enter');
  assert.equal(app.settings.volume, 75);
  for (let i = 0; i < 20; i += 1) {
    app.lastNavAt = 0;
    app.onKey('left');
  }
  assert.equal(app.settings.volume, 0);
  app.lastNavAt = 0;
  app.onKey('right');
  assert.equal(app.settings.volume, 5);

  // Никнейм (только переключатель строки, ввод — по Enter).
  press(app, 'down');
  assert.equal(app.settingsIndex, 3);
  press(app, 'left');
  assert.equal(app.settingsEditing, false);
  press(app, 'enter');
  assert.equal(app.settingsEditing, true);
  assert.equal(typeof app.settings.nickname, 'string');
  press(app, 'escape');
  assert.equal(app.settingsEditing, false);

  // Призрак и сетка.
  press(app, 'down');
  assert.equal(app.settingsIndex, 4);
  press(app, 'enter');
  assert.equal(app.settings.ghost, false);
  press(app, 'down');
  press(app, 'enter');
  assert.equal(app.settings.grid, false);

  // Задержка стрелок: шаг 10 мс, диапазон 0..1000, Enter сбрасывает на 170.
  press(app, 'down');
  assert.equal(app.settingsIndex, 6);
  press(app, 'left');
  assert.equal(app.settings.repeatDelay, 160);
  assert.equal(storage.loadSettings().repeatDelay, 160);
  press(app, 'right');
  press(app, 'right');
  assert.equal(app.settings.repeatDelay, 180);
  for (let i = 0; i < 30; i += 1) {
    app.lastNavAt = 0;
    app.onKey('left');
  }
  assert.equal(app.settings.repeatDelay, 0);
  for (let i = 0; i < 120; i += 1) {
    app.lastNavAt = 0;
    app.onKey('right');
  }
  assert.equal(app.settings.repeatDelay, 1000);
  press(app, 'enter');
  assert.equal(app.settings.repeatDelay, 170);
  press(app, 'left');
  assert.equal(app.settings.repeatDelay, 160);

  // Сложность меняется отдельно и не сбрасывается настройками поля.
  app.settings.difficulty = 'hard';
  app.commitSettings();

  // Сброс настроек.
  press(app, 'down');
  assert.equal(app.settingsIndex, 7);
  press(app, 'enter');
  assert.deepEqual(app.settings, {
    music: true,
    sfx: true,
    volume: 70,
    ghost: true,
    grid: true,
    repeatDelay: 170,
    difficulty: 'normal',
    nickname: 'Игрок',
  });
  assert.deepEqual(storage.loadSettings(), app.settings);
});

test('настройки: изменение никнейма с сохранением, отменой и сбросом', () => {
  const app = makeApp();
  app.menuIndex = 4;
  press(app, 'enter');
  assert.equal(app.screen, 'settings');
  press(app, 'down');
  press(app, 'down');
  press(app, 'down');
  assert.equal(app.settingsIndex, 3);
  press(app, 'enter');
  assert.equal(app.settingsEditing, true);

  // Очищаем старое значение и вводим новое.
  for (let i = 0; i < 20; i += 1) press(app, 'backspace');
  press(app, 'char', 'А');
  press(app, 'char', 'н');
  press(app, 'char', 'я');
  press(app, 'enter');
  assert.equal(app.settingsEditing, false);
  assert.equal(app.settings.nickname, 'Аня');
  assert.equal(storage.loadSettings().nickname, 'Аня');

  // Отмена по Esc возвращает прежний никнейм.
  press(app, 'enter');
  press(app, 'char', '!');
  assert.equal(app.settings.nickname, 'Аня!');
  press(app, 'escape');
  assert.equal(app.settingsEditing, false);
  assert.equal(app.settings.nickname, 'Аня');
  assert.equal(app.screen, 'settings');

  // Пустой никнейм сохранить нельзя: остаёмся в режиме ввода и показываем ошибку.
  press(app, 'enter');
  for (let i = 0; i < 10; i += 1) press(app, 'backspace');
  assert.equal(app.settings.nickname, '');
  press(app, 'enter');
  assert.equal(app.settingsEditing, true, 'после попытки сохранить пустой никнейм ввод продолжается');
  assert.match(app.settingsEditError, /пуст/i);
  assert.equal(app.settings.nickname, '');
  assert.equal(storage.loadSettings().nickname, 'Аня', 'пустой никнейм не сохранён');
  // Пробелы тоже считаются пустым никнеймом.
  press(app, 'space');
  press(app, 'enter');
  assert.equal(app.settingsEditing, true);
  // Отмена возвращает прежний никнейм.
  press(app, 'escape');
  assert.equal(app.settingsEditing, false);
  assert.equal(app.settingsEditError, '');
  assert.equal(app.settings.nickname, 'Аня');

  // Ограничение длины.
  press(app, 'enter');
  for (let i = 0; i < 10; i += 1) press(app, 'backspace');
  for (let i = 0; i < 30; i += 1) press(app, 'char', 'x');
  press(app, 'enter');
  assert.equal(Array.from(app.settings.nickname).length, 16);
  assert.equal(app.settings.nickname, 'xxxxxxxxxxxxxxxx');
});

test('мультиплеер: прокрутка истории чата в лобби', () => {
  const app = makeApp();
  app.screen = 'mp_lobby';
  app.mpLobby = {
    id: 'l1',
    name: 'Лобби',
    hostName: 'Игрок',
    mode: 'classic',
    difficulty: 'normal',
    maxPlayers: 2,
    hasPassword: false,
    players: [{ id: 'host', name: 'Игрок', isHost: true, ready: true, color: 0 }],
    youId: 'host',
    isHost: true,
  };
  for (let i = 1; i <= 6; i += 1) {
    app.pushMpChat({ id: `m${i}`, from: 'host', name: 'Игрок', text: `Сообщение ${i}` });
  }
  assert.equal(app.mpChatScroll, 0);

  press(app, 'pageup');
  assert.equal(app.mpChatScroll, 1);
  press(app, 'char', '[');
  assert.equal(app.mpChatScroll, 2);
  press(app, 'pageup');
  assert.equal(app.mpChatScroll, 3);
  press(app, 'pageup');
  assert.equal(app.mpChatScroll, 3, 'дальше старейшего сообщения прокрутка не идёт');
  press(app, 'pagedown');
  assert.equal(app.mpChatScroll, 2);
  press(app, 'char', ']');
  assert.equal(app.mpChatScroll, 1);
  press(app, 'char', 'ъ'); // ] в русской раскладке
  assert.equal(app.mpChatScroll, 0);

  press(app, 'pageup');
  press(app, 'pageup');
  assert.equal(app.mpChatScroll, 2);
  press(app, 'home');
  assert.equal(app.mpChatScroll, 3);
  press(app, 'end');
  assert.equal(app.mpChatScroll, 0);

  // Новое сообщение во время чтения истории не сдвигает выбранный фрагмент.
  press(app, 'pageup');
  press(app, 'pageup');
  assert.equal(app.mpChatScroll, 2);
  app.pushMpChat({ id: 'm7', from: 'p1', name: 'Другой', text: 'Новое сообщение' });
  assert.equal(app.mpChatScroll, 3);
  assert.equal(app.mpChat.length, 7);

  // Начало ввода возвращает чат к последним сообщениям; Esc отменяет ввод.
  press(app, 'char', 't');
  assert.equal(app.mpChatInput, '');
  assert.equal(app.mpChatScroll, 0);
  press(app, 'escape');
  assert.equal(app.mpChatInput, null);
});

test('экран рекордов закрывается по Enter и Esc', () => {
  const app = makeApp();
  app.menuIndex = 2;
  press(app, 'enter');
  assert.equal(app.screen, 'records');
  press(app, 'enter');
  assert.equal(app.screen, 'menu');
  assert.equal(app.menuIndex, 2);
  app.lastConfirmAt = 0;
  press(app, 'enter');
  press(app, 'escape');
  assert.equal(app.screen, 'menu');
});
