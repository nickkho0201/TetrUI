'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Canvas, Terminal } = require('../src/tui');
const { renderApp, WIDTH, HEIGHT, COUNTDOWN_STEP_MS } = require('../src/render');
const { Game, makeRng, DIFFICULTY_ORDER } = require('../src/tetris');
const { emptyScores, DEFAULT_SETTINGS } = require('../src/storage');

const STRIP = /\x1b\[[0-9;]*m/g;

function plainRows(canvas) {
  return canvas.toRows().map((row) => row.replace(STRIP, ''));
}

function makeApp(overrides = {}) {
  const base = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    scores: emptyScores(),
    now: 10_000,
    screen: 'menu',
    menuIndex: 0,
    difficultyIndex: 1,
    modeIndex: 0,
    settingsIndex: 0,
    game: null,
    gameState: null,
    countdownRemaining: COUNTDOWN_STEP_MS * 3,
    startFlashUntil: 0,
    scoreFlashUntil: 0,
    pauseIndex: 0,
    resultsIndex: 0,
    result: null,
    toast: null,
    trail: null,
  };
  return Object.assign(base, overrides);
}

function render(overrides) {
  const app = makeApp(overrides);
  const canvas = new Canvas(WIDTH, HEIGHT);
  renderApp(canvas, app);
  const rows = plainRows(canvas);
  assert.equal(rows.length, HEIGHT);
  for (const row of rows) {
    assert.equal(Array.from(row).length, WIDTH, 'каждая строка канвы должна быть шириной 100');
    assert.ok(!row.includes('undefined'), 'в кадре не должно быть undefined');
    assert.ok(!row.includes('NaN'), 'в кадре не должно быть NaN');
  }
  const text = rows.join('\n');
  // Обрезаем ведущие пробелы у строк для удобства поиска фраз.
  return { text, compact: rows.map((r) => r.trim()).join('\n'), rows };
}

function makeGame(mode = 'classic', difficulty = 'normal') {
  const game = new Game({ mode, difficulty, rng: makeRng(123) });
  game.start();
  game.drainEvents();
  return game;
}

function playingApp(extra = {}) {
  const game = makeGame();
  return makeApp(Object.assign({ screen: 'game', gameState: 'playing', game }, extra));
}

test('главное меню: все обязательные пункты и подсказки', () => {
  const { compact } = render();
  for (const phrase of [
    'TETRIS',
    'ИГРАТЬ',
    'СЛОЖНОСТЬ',
    'РЕКОРДЫ',
    'МУЛЬТИПЛЕЕР',
    'НАСТРОЙКИ',
    'ВЫХОД',
    'Нормальный',
    'ВАШ ПРОФИЛЬ',
    'ЛЕДЯНОЙ РАССВЕТ',
    'ENTER',
  ]) {
    assert.ok(compact.includes(phrase), `в меню нет «${phrase}»`);
  }
});

test('главное меню показывает рекорды и выбранную сложность', () => {
  const scores = emptyScores();
  scores.hard.classic = { score: 1600, lines: 12, level: 2, timeMs: 65_000, date: '' };
  scores.hard.endless = { score: 12_345, lines: 48, level: 6, timeMs: 400_000, date: '' };
  const app = makeApp({
    scores,
    settings: Object.assign({}, DEFAULT_SETTINGS, { difficulty: 'hard' }),
    menuIndex: 1,
  });
  const canvas = new Canvas(WIDTH, HEIGHT);
  renderApp(canvas, app);
  const text = plainRows(canvas).join('\n');
  assert.ok(text.includes('Сложный'));
  assert.ok(text.includes('1 600'));
  assert.ok(text.includes('12 345'));
  assert.ok(text.includes('▸'));
});

test('экран сложности: три уровня и их параметры', () => {
  const { compact } = render({ screen: 'difficulty', difficultyIndex: 1 });
  for (const phrase of ['ЛЁГКИЙ', 'НОРМАЛЬНЫЙ', 'СЛОЖНЫЙ', '850 мс', '600 мс', '380 мс', '✓ ВЫБРАНО', '−14%', '−18%', '−20%', '0,65 с', '0,50 с', '0,35 с', 'кажд. 12 л.', 'кажд. 10 л.', 'кажд. 8 л.']) {
    assert.ok(compact.includes(phrase), `на экране сложности нет «${phrase}»`);
  }
  assert.equal(DIFFICULTY_ORDER.length, 3);
});

test('экран выбора режима: классический и бесконечный', () => {
  const classic = render({ screen: 'mode', modeIndex: 0 }).compact;
  for (const phrase of ['ВЫБОР РЕЖИМА', 'КЛАССИЧЕСКИЙ', 'Цель — 1000 очков', 'БЕСКОНЕЧНЫЙ', 'Игра без финиша', 'ENTER — начать игру']) {
    assert.ok(classic.includes(phrase), `нет «${phrase}»`);
  }
  const classicCursor = render({ screen: 'mode', modeIndex: 0 }).text;
  const endlessCursor = render({ screen: 'mode', modeIndex: 1 }).text;
  assert.notEqual(classicCursor, endlessCursor);
});

test('экран настроек: все переключатели, громкость и никнейм', () => {
  const { compact } = render({ screen: 'settings', settingsIndex: 2 });
  for (const phrase of ['НАСТРОЙКИ', 'Музыка', 'Звуковые эффекты', 'Громкость', 'Никнейм', 'Игрок', 'Призрак фигуры', 'Сетка поля', 'Задержка стрелок', '170 мс', 'Сбросить настройки', '70%', 'ВКЛ', 'ENTER']) {
    assert.ok(compact.includes(phrase), `в настройках нет «${phrase}»`);
  }
  const focusedDelay = render({ screen: 'settings', settingsIndex: 6 }).compact;
  assert.ok(focusedDelay.includes('‹ 170 мс ›'));
  assert.ok(focusedDelay.includes('шаг 10 мс'));
  const customDelay = render({
    screen: 'settings',
    settingsIndex: 6,
    settings: Object.assign({}, DEFAULT_SETTINGS, { repeatDelay: 250 }),
  }).compact;
  assert.ok(customDelay.includes('‹ 250 мс ›'));
  const off = render({
    screen: 'settings',
    settings: Object.assign({}, DEFAULT_SETTINGS, { music: false, sfx: false, volume: 0, ghost: false, grid: false, nickname: 'Аня' }),
  }).compact;
  assert.ok(off.includes('ВЫКЛ'));
  assert.ok(off.includes('0%'));
  assert.ok(off.includes('Аня'));
  // В обычном состоянии строка никнейма не выглядит переключателем со стрелками.
  const focusedNick = render({
    screen: 'settings',
    settingsIndex: 3,
    settings: Object.assign({}, DEFAULT_SETTINGS, { nickname: 'Аня' }),
  }).compact;
  assert.ok(focusedNick.includes('Аня'));
  assert.ok(!focusedNick.includes('‹'));
  assert.ok(!focusedNick.includes('›'));
  const editing = render({
    screen: 'settings',
    settingsIndex: 3,
    settingsEditing: true,
    settings: Object.assign({}, DEFAULT_SETTINGS, { nickname: 'Аня' }),
  }).compact;
  assert.ok(editing.includes('Аня_'));
  assert.ok(editing.includes('ENTER  сохранить'));
  assert.ok(editing.includes('ESC  отменить'));
  // Пустое поле показывает placeholder, а не значение по умолчанию.
  const emptyEdit = render({
    screen: 'settings',
    settingsIndex: 3,
    settingsEditing: true,
    settings: Object.assign({}, DEFAULT_SETTINGS, { nickname: '' }),
  }).compact;
  assert.ok(emptyEdit.includes('введите ник'));
  assert.ok(!emptyEdit.includes('Игрок'));
  const emptyError = render({
    screen: 'settings',
    settingsIndex: 3,
    settingsEditing: true,
    settingsEditError: 'Никнейм не может быть пустым',
    settings: Object.assign({}, DEFAULT_SETTINGS, { nickname: '' }),
  }).compact;
  assert.ok(emptyError.includes('Никнейм не может быть пустым'));
});

test('экран рекордов: пустая таблица и заполненная', () => {
  const empty = render({ screen: 'records' }).compact;
  for (const phrase of ['РЕКОРДЫ', 'СЛОЖНОСТЬ', 'КЛАССИЧЕСКИЙ', 'БЕСКОНЕЧНЫЙ', 'Лёгкий', 'Нормальный', 'Сложный', 'нет результата']) {
    assert.ok(empty.includes(phrase), `в рекордах нет «${phrase}»`);
  }
  const scores = emptyScores();
  scores.easy.endless = { score: 9876, lines: 42, level: 4, timeMs: 305_000, date: '' };
  const filled = render({ screen: 'records', scores }).compact;
  assert.ok(filled.includes('9 876 очк.'));
  assert.ok(filled.includes('линий 42 · ур. 4 · 05:05'));
});

test('игровой экран: поле, счёт, цель, очередь и подсказки', () => {
  const app = playingApp();
  const game = app.game;
  setActiveOnBoard(game);
  const { compact } = render({ screen: 'game', gameState: 'playing', game });
  for (const phrase of [
    'СЧЁТ',
    'ЦЕЛЬ',
    '1 000 ОЧКОВ',
    'ОСТАЛОСЬ 1 000',
    'УРОВЕНЬ',
    'ЛИНИИ',
    'ВРЕМЯ',
    'СЛОЖНОСТЬ',
    'Нормальный',
    'ТЕМП',
    '600 мс',
    'СЛЕДУЮЩИЕ',
    'УПРАВЛЕНИЕ',
    'двигать',
    'ускорять падение',
    'поворот по часовой',
    'поворот против часовой',
    'мгновенный сброс',
    'пауза',
    'ПРОБЕЛ',
    'P / ESC',
    'ЦЕЛЬ 1000 ОЧКОВ',
  ]) {
    assert.ok(compact.includes(phrase), `на игровом экране нет «${phrase}»`);
  }
});

function setActiveOnBoard(game) {
  game.active = { type: 'T', rotation: 0, x: 3, y: 8 };
  game.queue = ['I', 'L', 'S'];
}

test('игровой экран бесконечного режима: прогресс уровня вместо цели', () => {
  const game = makeGame('endless', 'easy');
  game.lines = 5;
  setActiveOnBoard(game);
  const { compact } = render({ screen: 'game', gameState: 'playing', game });
  assert.ok(compact.includes('БЕСКОНЕЧНЫЙ'));
  assert.ok(compact.includes('БЕЗ ФИНИША'));
  assert.ok(compact.includes('∞ БЕСКОНЕЧНЫЙ'));
  assert.ok(compact.includes('ДО УР. 2: 7 ЛИН.'));
  assert.ok(compact.includes('Лёгкий'));
  assert.ok(compact.includes('850 мс'));
  assert.ok(!compact.includes('1 000 ОЧКОВ'));
});

test('тост за серию и очки отображаются в панели', () => {
  const game = makeGame('endless', 'normal');
  setActiveOnBoard(game);
  game.score = 1234;
  game.combo = 3;
  game.lines = 4;
  const { compact } = render({
    screen: 'game',
    gameState: 'playing',
    game,
    toast: { text: '+800 ТЕТРИС ×2', color: [250, 204, 21], until: 20_000 },
    now: 10_000,
  });
  assert.ok(compact.includes('+800 ТЕТРИС ×2'));
  assert.ok(compact.includes('СЕРИЯ ×3'));
});

test('оверлей обратного отсчёта', () => {
  const game = new Game({ mode: 'classic', difficulty: 'normal', rng: makeRng(5) });
  const { compact } = render({
    screen: 'game',
    gameState: 'countdown',
    game,
    countdownRemaining: COUNTDOWN_STEP_MS * 2 + 10,
  });
  assert.ok(compact.includes('ПРИГОТОВЬТЕСЬ'));
  assert.ok(compact.includes('Приготовьтесь собирать линии!'));
});

test('оверлей паузы: три пункта и выбранный пункт', () => {
  const game = makeGame();
  const { compact } = render({ screen: 'game', gameState: 'paused', game, pauseIndex: 1 });
  for (const phrase of ['ПАУЗА', 'Игра приостановлена', 'ПРОДОЛЖИТЬ', 'НАЧАТЬ ЗАНОВО', 'ВЫЙТИ В МЕНЮ', 'ESC / P']) {
    assert.ok(compact.includes(phrase), `на паузе нет «${phrase}»`);
  }
});

test('оверлей победы: счёт, статистика и новый рекорд', () => {
  const game = makeGame('classic', 'normal');
  game.score = 1600;
  game.lines = 12;
  game.level = 2;
  game.elapsed = 83_000;
  const { compact } = render({
    screen: 'game',
    gameState: 'results',
    game,
    result: {
      outcome: 'win',
      mode: 'classic',
      difficulty: 'normal',
      score: 1600,
      lines: 12,
      level: 2,
      timeMs: 83_000,
      newRecord: true,
      best: { score: 1600 },
    },
    resultsIndex: 0,
  });
  for (const phrase of ['ПОБЕДА!', 'Цель 1000 очков достигнута!', 'ЛИНИИ 12', 'УРОВЕНЬ 2', 'ВРЕМЯ 01:23', 'СЛОЖНОСТЬ Нормальный', 'КЛАССИЧЕСКИЙ', 'НОВЫЙ РЕКОРД!', 'ИГРАТЬ СНОВА', 'ВЫБРАТЬ РЕЖИМ', 'В МЕНЮ']) {
    assert.ok(compact.includes(phrase), `на экране победы нет «${phrase}»`);
  }
});

test('оверлей поражения: итоговый счёт и рекорд без нового рекорда', () => {
  const game = makeGame('endless', 'hard');
  game.score = 450;
  game.lines = 2;
  game.elapsed = 61_000;
  const { compact } = render({
    screen: 'game',
    gameState: 'results',
    game,
    result: {
      outcome: 'over',
      mode: 'endless',
      difficulty: 'hard',
      score: 450,
      lines: 2,
      level: 1,
      timeMs: 61_000,
      newRecord: false,
      best: { score: 5000 },
    },
    resultsIndex: 1,
  });
  for (const phrase of ['ИГРА ОКОНЧЕНА', 'Стакан заполнен', 'СЛОЖНОСТЬ Сложный', 'БЕСКОНЕЧНЫЙ', 'Рекорд: 5 000 очков', 'ВЫБРАТЬ РЕЖИМ']) {
    assert.ok(compact.includes(phrase), `на экране поражения нет «${phrase}»`);
  }
  assert.ok(!compact.includes('НОВЫЙ РЕКОРД!'));
});

test('мультиплеер: хаб показывает создание лобби и найденные лобби', () => {
  const lobby = {
    id: 'l1',
    name: 'Лобби Ивана',
    hostName: 'Иван',
    mode: 'classic',
    difficulty: 'hard',
    maxPlayers: 4,
    players: 2,
    hasPassword: true,
    address: '192.168.1.5',
    port: 5555,
    lastSeen: 10_000,
  };
  const { compact } = render({
    screen: 'mp_hub',
    mpLobbies: [lobby],
    mpSelected: 0,
    mpAddresses: ['192.168.1.5'],
  });
  for (const phrase of [
    'МУЛЬТИПЛЕЕР · ЛОКАЛЬНАЯ СЕТЬ',
    'ЛОББИ В ВАШЕЙ СЕТИ',
    'найдено: 1',
    '+  СОЗДАТЬ ЛОББИ',
    'Лобби Ивана',
    '2/4  КЛАССИЧЕСКИЙ · СЛОЖНЫЙ',
    '● ПАРОЛЬ',
    'Хост: Иван',
    '192.168.1.5',
    'Ваш адрес: 192.168.1.5',
  ]) {
    assert.ok(compact.includes(phrase), `в хабе нет «${phrase}»`);
  }
  const selectedLobby = render({ screen: 'mp_hub', mpLobbies: [lobby], mpSelected: 1, mpAddresses: [] }).text;
  const selectedCreate = render({ screen: 'mp_hub', mpLobbies: [lobby], mpSelected: 0, mpAddresses: [] }).text;
  assert.notEqual(selectedLobby, selectedCreate, 'курсор должен перемещаться по списку');
  const empty = render({ screen: 'mp_hub', mpLobbies: [], mpSelected: 0, mpAddresses: [] }).compact;
  assert.ok(empty.includes('Поиск лобби в локальной сети'));
  assert.ok(empty.includes('создайте лобби'));
});

test('мультиплеер: экран создания лобби с режимом, сложностью, лимитом игроков и паролем', () => {
  const form = {
    lobbyName: 'Лобби Ивана',
    modeIndex: 1,
    difficultyIndex: 2,
    maxPlayers: 4,
    password: '1234',
    field: 4,
    error: '',
    creating: false,
  };
  const { compact } = render({ screen: 'mp_create', mpForm: form });
  for (const phrase of [
    'СОЗДАНИЕ ЛОББИ',
    'Название',
    'Режим',
    'Сложность',
    'Макс. игроков',
    'Пароль',
    'Лобби Ивана',
    'Бесконечный',
    'игра без финиша',
    'Сложный',
    '380 мс / клетка',
    'до 4 игроков',
    '••••_',
    'СОЗДАТЬ ЛОББИ',
    'ENTER  далее / создать',
  ]) {
    assert.ok(compact.includes(phrase), `на экране создания нет «${phrase}»`);
  }
  assert.ok(!compact.includes('Игрок'), 'на экране создания нет поля никнейма');
  const classic = render({
    screen: 'mp_create',
    mpForm: { lobbyName: '', modeIndex: 0, difficultyIndex: 1, maxPlayers: 2, password: '', field: 2, error: '', creating: false },
  }).compact;
  assert.ok(classic.includes('Классический'));
  assert.ok(classic.includes('до 1000 очков'));
  assert.ok(classic.includes('‹ Нормальный ›'));
  assert.ok(classic.includes('600 мс / клетка'));
  assert.ok(classic.includes('дуэль'));
  assert.ok(classic.includes('без пароля'));
});

test('мультиплеер: экран пароля и состояния подключения', () => {
  const lobby = {
    id: 'l1',
    name: 'Лобби Ивана',
    hostName: 'Иван',
    mode: 'classic',
    maxPlayers: 4,
    players: 1,
    hasPassword: true,
  };
  const prompt = render({
    screen: 'mp_password',
    mpJoin: { lobby, password: '12', error: '', connecting: false },
  }).compact;
  for (const phrase of ['ПОДКЛЮЧЕНИЕ К ЛОББИ', 'Лобби Ивана', 'Хост: Иван', 'Классический', '1/4', 'защищено паролем', 'Введите пароль', '••_', 'ENTER  подключиться']) {
    assert.ok(prompt.includes(phrase), `на экране пароля нет «${phrase}»`);
  }
  const wrong = render({
    screen: 'mp_password',
    mpJoin: { lobby, password: '', error: 'Неверный пароль', connecting: false },
  }).compact;
  assert.ok(wrong.includes('Неверный пароль'));
  const connecting = render({
    screen: 'mp_password',
    mpJoin: { lobby, password: '12', error: '', connecting: true },
  }).compact;
  assert.ok(connecting.includes('Подключение'));
  const noPasswordLobby = { ...lobby, hasPassword: false };
  const failed = render({
    screen: 'mp_password',
    mpJoin: { lobby: noPasswordLobby, password: '', error: 'Не удалось подключиться к лобби', connecting: false },
  }).compact;
  assert.ok(failed.includes('Не удалось подключиться'));
  assert.ok(failed.includes('ESC  отмена'));
});

test('мультиплеер: экран лобби ожидания — настройки хоста, готовность игроков и подсказки', () => {
  const baseLobby = {
    id: 'l1',
    name: 'Лобби Ивана',
    hostName: 'Иван',
    mode: 'endless',
    difficulty: 'hard',
    maxPlayers: 4,
    hasPassword: true,
    mpLobbyCursor: 0,
    players: [
      { id: 'host', name: 'Иван', isHost: true, ready: true },
      { id: 'p1', name: 'Пётр', isHost: false, ready: false },
    ],
    youId: 'host',
    isHost: true,
  };
  const hostView = render({ screen: 'mp_lobby', mpLobby: baseLobby }).compact;
  for (const phrase of [
    'ЛОББИ ОЖИДАНИЯ',
    'ИНФОРМАЦИЯ',
    'Лобби Ивана',
    '‹ Бесконечный ›',
    'Сложность',
    'Сложный',
    'установлен',
    'ХОСТ',
    'ИГРОКИ',
    '2 / 4',
    '★ Иван',
    'ХОСТ',
    '• Пётр',
    'НЕ ГОТОВ',
    '↑ ↓  настройка      ← →  изменить      ENTER  начать      T  чат      ESC  закрыть',
    'Ожидаем готовности игроков',
    'ЧАТ ЛОББИ',
    'PgUp/PgDn или [ ] — прокрутка',
    'Чат пуст — нажмите T, чтобы написать сообщение',
    '[ T ] написать сообщение в чат',
  ]) {
    assert.ok(hostView.includes(phrase), `в лобби хоста нет «${phrase}»`);
  }
  assert.ok(!hostView.includes('ВЫ ХОСТ'), 'статус хоста без персонализации');
  assert.ok(!hostView.includes('ВЫ НЕ ГОТОВ'), 'статус готовности без персонализации');

  // Отступ сверху и такой же отступ между логотипом и заголовком.
  const full = render({ screen: 'mp_lobby', mpLobby: baseLobby });
  assert.equal(full.rows[0].trim(), '', 'строка над логотипом должна быть пустой');
  assert.ok(full.rows[1].includes('█'), 'логотип начинается со второй строки');
  assert.ok(full.rows[5].includes('█'), 'логотип занимает строки 1–5');
  assert.equal(full.rows[6].trim(), '', 'между логотипом и заголовком пустая строка');
  assert.ok(full.rows[7].includes('ЛОББИ ОЖИДАНИЯ'), 'заголовок идёт через отступ после логотипа');
  assert.ok(full.rows[20].includes('ЧАТ ЛОББИ') === false || full.rows[21].includes('ЧАТ ЛОББИ'));
  assert.ok(full.rows[21].includes('ЧАТ ЛОББИ'), 'чат расположен внизу под блоками информации и игроков');
  const hostCursor = render({ screen: 'mp_lobby', mpLobby: baseLobby, mpLobbyCursor: 1 }).compact;
  assert.ok(hostCursor.includes('‹ Сложный ›'));
  const allReady = render({
    screen: 'mp_lobby',
    mpLobby: { ...baseLobby, players: [baseLobby.players[0], { ...baseLobby.players[1], ready: true }] },
  }).compact;
  assert.ok(allReady.includes('ГОТОВ'));
  assert.ok(allReady.includes('Все игроки готовы!'));

  const guestLobby = {
    ...baseLobby,
    mode: 'classic',
    difficulty: 'normal',
    youId: 'p1',
    isHost: false,
    players: [baseLobby.players[0], { ...baseLobby.players[1], ready: false }],
  };
  const guestView = render({ screen: 'mp_lobby', mpLobby: guestLobby }).compact;
  for (const phrase of [
    'ГОСТЬ',
    'ENTER / ПРОБЕЛ  готов / не готов      T  чат      ESC  покинуть лобби',
    'Вы не готовы. Нажмите ENTER или ПРОБЕЛ',
  ]) {
    assert.ok(guestView.includes(phrase), `в лобби гостя нет «${phrase}»`);
  }
  const guestReady = render({
    screen: 'mp_lobby',
    mpLobby: { ...guestLobby, players: [baseLobby.players[0], { ...baseLobby.players[1], ready: true }] },
  }).compact;
  assert.ok(guestReady.includes('ГОТОВ'));
  assert.ok(!guestReady.includes('ВЫ ГОТОВ'));
  assert.ok(guestReady.includes('Вы готовы. Ждём, пока хост начнёт игру'));
});

test('мультиплеер: чат лобби — цвета игроков, прокрутка истории, ввод и отмена', () => {
  const lobby = {
    id: 'l1',
    name: 'Лобби Ивана',
    hostName: 'Иван',
    mode: 'classic',
    difficulty: 'normal',
    maxPlayers: 4,
    hasPassword: false,
    players: [
      { id: 'host', name: 'Иван', isHost: true, ready: true, color: 0 },
      { id: 'p1', name: 'Пётр', isHost: false, ready: true, color: 1 },
      { id: 'p2', name: 'Ольга', isHost: false, ready: true, color: 2 },
    ],
    youId: 'host',
    isHost: true,
  };
  const chat = [
    { id: 'm1', from: 'host', name: 'Иван', color: 0, text: 'Привет всем!' },
    { id: 'm2', from: 'p1', name: 'Пётр', color: 1, text: 'Готов к игре' },
    { id: 'm3', from: 'p2', name: 'Ольга', color: 2, text: 'Удачи!' },
    { id: 'm4', from: 'host', name: 'Иван', color: 0, text: 'Последнее сообщение' },
    { id: 'm5', from: 'p1', name: 'Пётр', color: 1, text: 'Поехали?' },
  ];
  const app = makeApp({ screen: 'mp_lobby', mpLobby: lobby, mpChat: chat });
  const canvas = new Canvas(WIDTH, HEIGHT);
  renderApp(canvas, app);
  const rows = plainRows(canvas);
  for (const row of rows) {
    assert.equal(Array.from(row).length, WIDTH);
    assert.ok(!row.includes('undefined'));
    assert.ok(!row.includes('NaN'));
  }
  const compact = rows.map((r) => r.trim()).join('\n');
  for (const phrase of ['ЧАТ ЛОББИ', 'Ольга: Удачи!', 'Иван: Последнее сообщение', 'Пётр: Поехали?']) {
    assert.ok(compact.includes(phrase), `в чате лобби нет «${phrase}»`);
  }
  assert.ok(!compact.includes('Привет всем!'), 'внизу показываются только последние три сообщения');

  // Никнеймы разных игроков подсвечены разными цветами.
  const rowOlga = rows.findIndex((r) => r.includes('Ольга: Удачи!'));
  const rowPetr = rows.findIndex((r) => r.includes('Пётр: Поехали?'));
  const rowIvan = rows.findIndex((r) => r.includes('Иван: Последнее сообщение'));
  assert.ok(rowOlga >= 0 && rowPetr >= 0 && rowIvan >= 0);
  const nameStyle = (rowIndex, name) => canvas.styles[rowIndex * WIDTH + rows[rowIndex].indexOf(name)];
  const textStyle = (rowIndex, text) => canvas.styles[rowIndex * WIDTH + rows[rowIndex].indexOf(text)];
  const styleOlga = nameStyle(rowOlga, 'Ольга:');
  const stylePetr = nameStyle(rowPetr, 'Пётр:');
  const styleIvan = nameStyle(rowIvan, 'Иван:');
  assert.notEqual(styleOlga, stylePetr, 'у Ольги и Петра должны быть разные цвета');
  assert.notEqual(styleOlga, styleIvan, 'у Ольги и Ивана должны быть разные цвета');
  assert.notEqual(stylePetr, styleIvan, 'у Петра и Ивана должны быть разные цвета');
  assert.notEqual(styleOlga, textStyle(rowOlga, 'Удачи!'));
  assert.notEqual(stylePetr, textStyle(rowPetr, 'Поехали?'));

  // Подсветка игрока в списке игроков совпадает с цветом его никнейма в чате.
  const playerChecks = [
    ['Иван', '★ Иван', rowIvan, 'Иван:'],
    ['Пётр', '• Пётр', rowPetr, 'Пётр:'],
    ['Ольга', '• Ольга', rowOlga, 'Ольга:'],
  ];
  for (const [name, marker, chatRow, chatName] of playerChecks) {
    const listRow = rows.findIndex((r) => r.includes(marker));
    assert.ok(listRow >= 0, `в списке игроков нет «${marker}»`);
    const listStyle = canvas.styles[listRow * WIDTH + rows[listRow].lastIndexOf(name)];
    const chatStyle = canvas.styles[chatRow * WIDTH + rows[chatRow].indexOf(chatName)];
    assert.equal(listStyle, chatStyle, `цвет игрока «${name}» в списке должен совпадать с цветом в чате`);
  }

  // Прокрутка к истории: видны более старые сообщения и индикатор позиции.
  const scrolled = render({ screen: 'mp_lobby', mpLobby: lobby, mpChat: chat, mpChatScroll: 2 }).compact;
  assert.ok(scrolled.includes('Привет всем!'));
  assert.ok(scrolled.includes('Готов к игре'));
  assert.ok(scrolled.includes('Удачи!'));
  assert.ok(!scrolled.includes('Поехали?'));
  assert.ok(scrolled.includes('3/5'));

  // Ввод сообщения.
  const editing = render({ screen: 'mp_lobby', mpLobby: lobby, mpChat: chat, mpChatInput: 'привет_' }).compact;
  assert.ok(editing.includes('▸ привет_'));
  assert.ok(editing.includes('ENTER  отправить      ESC  отмена'));
  const emptyInput = render({ screen: 'mp_lobby', mpLobby: lobby, mpChat: [], mpChatInput: '' }).compact;
  assert.ok(emptyInput.includes('▸ введите сообщение'));
  const notice = render({ screen: 'mp_lobby', mpLobby: lobby, mpChat: [], mpNotice: { text: 'Не все игроки готовы', color: [251, 113, 133], until: 20_000 }, now: 10_000 }).compact;
  assert.ok(notice.includes('Не все игроки готовы'));
});

function mpMatchFixture(extra = {}) {
  return Object.assign(
    {
      gameId: 1,
      mode: 'classic',
      difficulty: 'normal',
      youId: 'host',
      youName: 'Иван',
      players: [
        { id: 'host', name: 'Иван', isHost: true },
        { id: 'p1', name: 'Пётр', isHost: false },
      ],
      states: [
        { id: 'host', name: 'Иван', score: 300, lines: 3, level: 1, finished: false, outcome: null },
        { id: 'p1', name: 'Пётр', score: 500, lines: 5, level: 1, finished: false, outcome: null },
      ],
      localFinished: false,
      localOutcome: null,
      gameOver: null,
      winnerId: null,
      reason: null,
    },
    extra,
  );
}

test('мультиплеер: игровой экран с живой таблицей игроков', () => {
  const game = makeGame('classic', 'normal');
  game.score = 300;
  game.lines = 3;
  setActiveOnBoard(game);
  const { compact } = render({ screen: 'game', gameState: 'playing', game, mpMatch: mpMatchFixture() });
  for (const phrase of [
    'СЕТЕВОЙ МАТЧ',
    'КЛАССИЧЕСКИЙ',
    'СОСТЯЗАНИЕ',
    '2 ИГР.',
    'ИГРОК',
    'ОЧКИ',
    'СТАТУС',
    'Пётр',
    '500',
    'ИГРА',
    'МЕСТО',
    '2 ИЗ 2',
    'МАТЧ ИДЁТ В РЕАЛЬНОМ ВРЕМЕНИ',
    'P / ESC — меню выхода',
    'ПЕРВЫЙ, КТО НАБЕРЁТ 1000 ОЧКОВ',
  ]) {
    assert.ok(compact.includes(phrase), `на сетевом игровом экране нет «${phrase}»`);
  }
});

test('мультиплеер: меню выхода из матча без паузы, ожидание соперников и итоги с выбывшими', () => {
  const game = makeGame('classic', 'normal');
  game.score = 300;
  const hostMenu = render({
    screen: 'game',
    gameState: 'match_menu',
    game,
    mpMenuIndex: 1,
    mpHost: {},
    mpMatch: mpMatchFixture(),
  }).compact;
  for (const phrase of ['МЕНЮ МАТЧА', 'Игра продолжается — паузы в сети нет', 'ПРОДОЛЖИТЬ ИГРУ', 'ЗАВЕРШИТЬ МАТЧ И В ЛОББИ', 'ВЫЙТИ В МЕНЮ', 'ESC / P  вернуться в игру']) {
    assert.ok(hostMenu.includes(phrase), `в меню матча хоста нет «${phrase}»`);
  }
  assert.ok(!hostMenu.includes('ПАУЗА'));
  const guestMenu = render({
    screen: 'game',
    gameState: 'match_menu',
    game,
    mpMenuIndex: 0,
    mpMatch: mpMatchFixture(),
  }).compact;
  assert.ok(guestMenu.includes('ВЫЙТИ В ЛОББИ'));
  assert.ok(!guestMenu.includes('ЗАВЕРШИТЬ МАТЧ'));

  const waiting = render({
    screen: 'game',
    gameState: 'mp_wait',
    game,
    mpMatch: mpMatchFixture({ localFinished: true, localOutcome: 'over' }),
  }).compact;
  for (const phrase of ['ВЫ ЗАВЕРШИЛИ ИГРУ', 'Стакан заполнен — ждём соперников', 'Соперники продолжают', 'ESC — выйти в лобби или меню']) {
    assert.ok(waiting.includes(phrase), `в ожидании соперников нет «${phrase}»`);
  }

  const finalPlayers = [
    { id: 'host', name: 'Иван', score: 600, lines: 6, level: 1, finished: true, outcome: 'over' },
    { id: 'p1', name: 'Пётр', score: 1000, lines: 12, level: 2, finished: true, outcome: 'win' },
    { id: 'p2', name: 'Ольга', score: 400, lines: 4, level: 1, finished: true, outcome: 'left' },
  ];
  const lost = render({
    screen: 'game',
    gameState: 'results',
    game,
    resultsIndex: 0,
    mpMatch: mpMatchFixture({
      states: finalPlayers,
      winnerId: 'p1',
      reason: 'classic_target',
      localFinished: true,
      localOutcome: 'over',
      gameOver: { gameId: 1, winnerId: 'p1', reason: 'classic_target', players: finalPlayers },
    }),
  }).compact;
  for (const phrase of [
    'МАТЧ ЗАВЕРШЁН',
    'Пётр первым набрал 1000 очков!',
    '1. Пётр',
    '2. Иван (вы)',
    '3. Ольга',
    'ПОБЕДА',
    'ВЫБЫЛ',
    'ВАШ РЕЗУЛЬТАТ: 600 ОЧК.',
    'ВЕРНУТЬСЯ В ЛОББИ',
    'ВЫЙТИ В МЕНЮ',
  ]) {
    assert.ok(lost.includes(phrase), `на экране итогов нет «${phrase}»`);
  }
  assert.ok(!lost.includes('ФИНИШ'));
  assert.equal((lost.match(/ВЫБЫЛ/g) || []).length >= 2, true, 'у каждого выбывшего указан статус «ВЫБЫЛ»');
  assert.ok(lost.includes('3. Ольга'), 'выбывший игрок остаётся в итоговой таблице');

  const winPlayers = [
    { id: 'host', name: 'Иван', score: 1000, lines: 12, level: 2, finished: true, outcome: 'win' },
    { id: 'p1', name: 'Пётр', score: 800, lines: 9, level: 1, finished: true, outcome: 'over' },
  ];
  const won = render({
    screen: 'game',
    gameState: 'results',
    game,
    resultsIndex: 1,
    mpMatch: mpMatchFixture({ states: winPlayers, winnerId: 'host', reason: 'classic_target', localFinished: true, localOutcome: 'win', gameOver: { gameId: 1, winnerId: 'host', reason: 'classic_target', players: winPlayers } }),
  }).compact;
  assert.ok(won.includes('ПОБЕДА!'));
  assert.ok(won.includes('1. Иван (вы)'));
});

test('терминальный рендер: центрирование, дифф строк и уведомление о размере', () => {
  const writes = [];
  const output = {
    columns: 120,
    rows: 30,
    write(data) {
      writes.push(data);
    },
  };
  const terminal = new Terminal(output);
  terminal.enter();

  const app = makeApp();
  const canvas = new Canvas(WIDTH, HEIGHT);
  renderApp(canvas, app);

  // 1-й кадр: полная отрисовка.
  assert.equal(terminal.render(canvas), true);
  const first = writes.join('');
  assert.ok(first.includes('\x1b[?2026h'));
  assert.ok(first.includes('\x1b[?2026l'));
  assert.ok(first.includes('\x1b[1;11H'), 'канва 100 колонок должна центрироваться в 120: offsetX = 10');

  // 2-й кадр без изменений: терминал не получает данных.
  const countBefore = writes.length;
  terminal.render(canvas);
  assert.equal(writes.length, countBefore, 'неизменившийся кадр не должен перерисовываться');

  // Меняем одну строку — обновляется только она.
  canvas.text(0, 0, 'X', 0);
  terminal.render(canvas);
  const diff = writes[writes.length - 1];
  assert.ok(diff.includes('\x1b[1;11H'));
  assert.ok(diff.includes('X'));

  // Маленький терминал: канва не рисуется, выводится уведомление.
  output.columns = 80;
  output.rows = 24;
  terminal.updateSize();
  assert.equal(terminal.render(canvas), false);
  terminal.renderNotice(WIDTH, HEIGHT);
  const notice = writes[writes.length - 1];
  assert.ok(notice.includes('Увеличьте окно терминала'));
  assert.ok(notice.includes('80 × 24'));
  assert.ok(notice.includes('100 × 30'));
});
