'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tetris-tui-mp-'));
process.env.TETRIS_DATA_DIR = tempDir;

const { App } = require('../src/main');
const storage = require('../src/storage');
const { LanDiscoveryListener } = require('../src/net');

test.after(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (error) {
    // ignore
  }
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 5000, label = 'условие') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await delay(15);
  }
  throw new Error(`Таймаут ожидания: ${label}`);
}

async function freeUdpPort() {
  const probe = new LanDiscoveryListener({ port: 0 });
  await probe.start();
  const port = probe.getPort();
  probe.close();
  await delay(20);
  return port;
}

function makeApp(mpOptions) {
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
  const app = new App({ audio, terminal, mpOptions });
  app.running = true;
  app.render = () => {};
  app.sfxLog = sfx;
  app.musicLog = music;
  return app;
}

function press(app, name, ch = '') {
  app.lastNavAt = 0;
  app.lastConfirmAt = 0;
  app.onKey(name, ch);
}

function typeText(app, text) {
  for (const ch of text) press(app, 'char', ch);
}

function setNickname(app, nickname) {
  app.settings.nickname = nickname;
  app.commitSettings();
}

test('P2P через интерфейс: никнейм из настроек, пароль, готовность, общий сид, матч и смена настроек', async () => {
  const udpPort = await freeUdpPort();
  const mpOptions = {
    udpPort,
    broadcastTargets: [{ address: '127.0.0.1', port: udpPort }],
    announceIntervalMs: 100,
    lobbyTtlMs: 2500,
  };
  const host = makeApp(mpOptions);
  const guest = makeApp(mpOptions);
  try {
    setNickname(host, 'Хозяин');
    setNickname(guest, 'Гость');

    // Хост: меню -> МУЛЬТИПЛЕЕР -> СОЗДАТЬ ЛОББИ.
    host.menuIndex = 3;
    press(host, 'enter');
    assert.equal(host.screen, 'mp_hub');
    assert.ok(host.mpDiscovery, 'поиск лобби запускается сразу при входе в хаб');
    press(host, 'enter');
    assert.equal(host.screen, 'mp_create');
    assert.equal(host.mpForm.lobbyName, 'Лобби Хозяин');
    assert.equal('name' in host.mpForm, false, 'в форме создания нет поля никнейма');

    // Поле 0 (название) -> 1 (режим) -> 2 (сложность) -> 3 (лимит) -> 4 (пароль) -> 5 (создать).
    for (let i = 0; i < 40; i += 1) press(host, 'backspace');
    typeText(host, 'LAN');
    press(host, 'enter');
    assert.equal(host.mpForm.field, 1);
    // Режим оставляем классическим.
    press(host, 'enter');
    assert.equal(host.mpForm.field, 2);
    // Сложность меняем на «Сложный».
    press(host, 'right');
    assert.equal(host.mpForm.difficultyIndex, 2);
    press(host, 'enter');
    assert.equal(host.mpForm.field, 3);
    press(host, 'enter');
    assert.equal(host.mpForm.field, 4);
    typeText(host, '1234');
    press(host, 'enter');
    assert.equal(host.mpForm.field, 5);
    press(host, 'enter');

    await waitUntil(() => host.screen === 'mp_lobby', 4000, 'хост открыл лобби');
    assert.equal(host.mpForm, null);
    assert.ok(host.mpHost);
    assert.equal(host.mpLobby.isHost, true);
    assert.equal(host.mpLobby.name, 'LAN');
    assert.equal(host.mpLobby.hostName, 'Хозяин', 'имя хоста берётся из настроек, а не из ОС');
    assert.equal(host.mpLobby.mode, 'classic');
    assert.equal(host.mpLobby.difficulty, 'hard');
    assert.equal(host.mpLobby.maxPlayers, 2);
    assert.equal(host.mpLobby.hasPassword, true);
    assert.equal(host.mpLobby.players.length, 1);
    assert.equal(host.mpLobby.players[0].ready, true, 'хост всегда готов');
    assert.equal(host.mpDiscovery, null, 'в лобби поиск отключается');

    // Гость заходит в хаб и автоматически видит лобби хоста.
    guest.menuIndex = 3;
    press(guest, 'enter');
    assert.equal(guest.screen, 'mp_hub');
    await waitUntil(() => guest.mpLobbies.length === 1, 4000, 'гость увидел лобби в хабе');
    const seen = guest.mpLobbies[0];
    assert.equal(seen.name, 'LAN');
    assert.equal(seen.hostName, 'Хозяин');
    assert.equal(seen.hasPassword, true);
    assert.equal(seen.mode, 'classic');
    assert.equal(seen.difficulty, 'hard');
    assert.equal(seen.players, 1);
    assert.equal(seen.maxPlayers, 2);

    // Пароль: сначала неверный, затем верный.
    press(guest, 'down');
    assert.equal(guest.mpSelected, 1);
    press(guest, 'enter');
    assert.equal(guest.screen, 'mp_password');
    assert.equal(guest.mpJoin.lobby.hasPassword, true);
    assert.equal(guest.mpClient, null, 'до ввода пароля подключение не начинается');
    typeText(guest, '0000');
    press(guest, 'enter');
    await waitUntil(() => guest.mpJoin && !guest.mpJoin.connecting && guest.mpJoin.error === 'Неверный пароль', 4000, 'отказ по паролю');
    for (let i = 0; i < 4; i += 1) press(guest, 'backspace');
    typeText(guest, '1234');
    press(guest, 'enter');
    await waitUntil(() => guest.screen === 'mp_lobby', 4000, 'гость вошёл в лобби');
    assert.equal(guest.mpLobby.isHost, false);
    assert.equal(guest.mpLobby.difficulty, 'hard');
    assert.equal(guest.mpLobby.players.length, 2);
    const guestId = guest.mpLobby.youId;
    const guestName = guest.mpLobby.players.find((p) => !p.isHost).name;
    assert.equal(guestName, 'Гость', 'имя гостя берётся из настроек');
    assert.equal(guest.mpLobby.players.find((p) => !p.isHost).ready, false, 'вошедший игрок сразу не готов');
    await waitUntil(() => host.mpLobby.players.length === 2, 4000, 'хост видит второго игрока');
    assert.equal(host.mpLobby.players.find((p) => !p.isHost).ready, false);
    assert.deepEqual(guest.mpChat, []);

    // Чат лобби: гость пишет сообщение, его получают все; Enter в чате не меняет готовность.
    press(guest, 'char', 't');
    assert.equal(guest.mpChatInput, '');
    typeText(guest, 'Привет');
    press(guest, 'space');
    typeText(guest, 'всем');
    assert.equal(guest.mpChatInput, 'Привет всем');
    press(guest, 'enter');
    assert.equal(guest.mpChatInput, null);
    await waitUntil(() => host.mpChat.length === 1 && guest.mpChat.length === 1, 3000, 'сообщение гостя доставлено');
    assert.equal(host.mpChat[0].text, 'Привет всем');
    assert.equal(host.mpChat[0].name, 'Гость');
    assert.equal(guest.mpChat[0].name, 'Гость');
    assert.equal(typeof host.mpChat[0].color, 'number');
    assert.equal(host.mpChat[0].color, guest.mpChat[0].color, 'цвет игрока одинаков у всех');
    assert.equal(guest.mpLobby.players.find((p) => !p.isHost).ready, false, 'Enter в чате не переключил готовность');

    // Хост отвечает — сообщение автоматически получает гость.
    press(host, 'char', 't');
    assert.equal(host.mpChatInput, '');
    typeText(host, 'Hi');
    press(host, 'enter');
    await waitUntil(() => host.mpChat.length === 2 && guest.mpChat.length === 2, 3000, 'сообщение хоста доставлено');
    assert.equal(guest.mpChat[1].text, 'Hi');
    assert.equal(guest.mpChat[1].name, 'Хозяин');
    assert.equal(host.mpChat[1].from, 'host');
    assert.notEqual(guest.mpChat[0].color, guest.mpChat[1].color, 'у хоста и гостя разные цвета в чате');

    // Esc отменяет ввод, кириллическая «е» (клавиша T) тоже открывает чат.
    press(guest, 'char', 'е');
    assert.equal(guest.mpChatInput, '');
    typeText(guest, 'abc');
    press(guest, 'escape');
    assert.equal(guest.mpChatInput, null);
    assert.equal(guest.screen, 'mp_lobby');
    assert.equal(host.mpChat.length, 2, 'отменённое сообщение не отправлено');

    // Хост не может стартовать, пока гость не готов.
    press(host, 'enter');
    assert.equal(host.screen, 'mp_lobby');
    assert.ok(host.mpNotice && /готов/i.test(host.mpNotice.text));
    assert.equal(host.mpHost.phase, 'lobby');

    // Гость переключает готовность.
    press(guest, 'enter');
    await waitUntil(() => host.mpLobby.players.find((p) => !p.isHost).ready === true, 3000, 'хост видит готовность');
    assert.equal(guest.mpLobby.players.find((p) => !p.isHost).ready, true);
    press(guest, 'space');
    await waitUntil(() => host.mpLobby.players.find((p) => !p.isHost).ready === false, 3000, 'готовность снята');
    press(guest, 'enter');
    await waitUntil(() => host.mpLobby.players.find((p) => !p.isHost).ready === true, 3000, 'снова готов');

    // Хост начинает матч.
    press(host, 'enter');
    await waitUntil(() => host.screen === 'game' && host.gameState === 'countdown', 3000, 'отсчёт у хоста');
    await waitUntil(() => guest.screen === 'game' && guest.gameState === 'countdown', 3000, 'отсчёт у гостя');
    assert.equal(host.mpMatch.gameId, guest.mpMatch.gameId);
    assert.equal(host.mpMatch.mode, 'classic');
    assert.equal(host.mpMatch.difficulty, 'hard');
    assert.equal(host.mpMatch.seed, guest.mpMatch.seed, 'у всех игроков одинаковый сид');
    assert.deepEqual(host.game.queue, guest.game.queue, 'очередь фигур совпадает сразу');

    host.beginPlaying();
    guest.beginPlaying();
    assert.equal(host.gameState, 'playing');
    assert.equal(guest.gameState, 'playing');

    // Одинаковый сид — одинаковая последовательность фигур при одинаковых действиях.
    const hostSeq = [host.game.active.type];
    const guestSeq = [guest.game.active.type];
    for (let i = 0; i < 6; i += 1) {
      host.game.hardDrop();
      guest.game.hardDrop();
      host.game.drainEvents();
      guest.game.drainEvents();
      hostSeq.push(host.game.active ? host.game.active.type : null);
      guestSeq.push(guest.game.active ? guest.game.active.type : null);
    }
    assert.deepEqual(hostSeq, guestSeq, 'порядок фигур у игроков одинаковый');
    assert.equal(new Set(hostSeq.slice(0, 7)).size, 7, 'за первый 7-bag выпали все 7 фигур');

    // Esc/P в мультиплеере открывает меню выхода, но не ставит игру на паузу.
    press(guest, 'escape');
    assert.equal(guest.gameState, 'match_menu');
    assert.equal(guest.mpMatch.localFinished, false);
    const elapsedBefore = guest.game.elapsed;
    guest.lastTickAt = Date.now() - 60;
    guest.tick();
    assert.ok(guest.game.elapsed > elapsedBefore, 'во время меню матч продолжает идти');
    press(guest, 'escape');
    assert.equal(guest.gameState, 'playing');
    // P на хосте тоже открывает меню и закрывается.
    press(host, 'char', 'p');
    assert.equal(host.gameState, 'match_menu');
    press(host, 'char', 'p');
    assert.equal(host.gameState, 'playing');

    // Прогресс хоста в реальном времени виден гостю.
    host.game.score = 600;
    host.game.lines = 6;
    host.syncMpState();
    await waitUntil(() => {
      const st = guest.mpMatch.states.find((s) => s.id === 'host');
      return st && st.score === 600 && st.lines === 6;
    }, 3000, 'гость видит счёт хоста');

    // Гость первым набирает 1000 — матч завершается у обоих.
    guest.game.score = 1000;
    guest.game.lines = 12;
    guest.game.level = 2;
    guest.finishLocalMpRound('win');
    await waitUntil(() => host.gameState === 'results', 3000, 'итоги у хоста');
    await waitUntil(() => guest.gameState === 'results', 3000, 'итоги у гостя');
    assert.equal(host.mpMatch.winnerId, guest.mpMatch.youId);
    assert.equal(guest.mpMatch.winnerId, guest.mpMatch.youId);
    assert.equal(host.mpMatch.gameOver.reason, 'classic_target');
    assert.equal(guest.mpMatch.gameOver.reason, 'classic_target');
    assert.equal(host.mpMatch.states.length, 2, 'в итогах все участники');
    assert.equal(guest.sfxLog.some((s) => s.name === 'victory'), true);
    assert.equal(host.sfxLog.some((s) => s.name === 'gameover'), true);
    assert.equal(storage.getBest('classic', 'hard'), null, 'сетевая партия не меняет личные рекорды');

    // Возврат в лобби: готовность сброшена.
    press(guest, 'enter');
    assert.equal(guest.screen, 'mp_lobby');
    press(host, 'enter');
    assert.equal(host.screen, 'mp_lobby');
    assert.equal(host.mpLobby.players.length, 2);
    assert.equal(guest.mpLobby.players.length, 2);
    assert.equal(host.mpLobby.players.find((p) => !p.isHost).ready, false, 'после матча готовность сброшена');
    assert.equal(guest.mpLobby.players.find((p) => !p.isHost).ready, false);
    assert.equal(host.mpChat.length, 2, 'история чата сохраняется при возврате в лобби');
    assert.equal(guest.mpChat.length, 2);

    // Хост меняет режим и сложность прямо в лобби.
    press(host, 'right');
    assert.equal(host.mpLobby.mode, 'endless');
    await waitUntil(() => guest.mpLobby.mode === 'endless', 3000, 'гость видит новый режим');
    press(host, 'down');
    assert.equal(host.mpLobbyCursor, 1);
    press(host, 'right');
    assert.equal(host.mpLobby.difficulty, 'easy');
    await waitUntil(() => guest.mpLobby.difficulty === 'easy', 3000, 'гость видит новую сложность');

    // Гость готовится, хост начинает второй матч.
    press(guest, 'enter');
    await waitUntil(() => host.mpLobby.players.find((p) => !p.isHost).ready === true, 3000, 'гость готов ко второму матчу');
    press(host, 'enter');
    await waitUntil(() => host.gameState === 'countdown' && guest.gameState === 'countdown', 3000, 'старт второго матча');
    assert.equal(host.mpMatch.mode, 'endless');
    assert.equal(host.mpMatch.difficulty, 'easy');
    host.beginPlaying();
    guest.beginPlaying();

    // Гость выходит из матча в лобби (оставаясь на связи): хост побеждает, гость в итогах как выбывший.
    press(guest, 'escape');
    assert.equal(guest.gameState, 'match_menu');
    press(guest, 'down');
    assert.equal(guest.mpMenuIndex, 1);
    press(guest, 'enter');
    assert.equal(guest.screen, 'mp_lobby', 'гость вернулся в лобби');
    assert.ok(guest.mpClient, 'соединение гостя с лобби сохранено');
    await waitUntil(() => host.gameState === 'results', 3000, 'хост получил итоги после выхода гостя');
    assert.equal(host.mpMatch.winnerId, 'host');
    const leftPlayer = host.mpMatch.states.find((s) => s.id === guestId);
    assert.equal(leftPlayer.outcome, 'left');
    assert.equal(leftPlayer.finished, true);
    await waitUntil(() => guest.mpLobby.players.find((p) => !p.isHost).ready === false, 2000, 'гость снова не готов');
    press(host, 'enter');
    assert.equal(host.screen, 'mp_lobby');

    // Хост завершает матч в лобби через меню матча — гость возвращается в лобби.
    press(guest, 'enter');
    await waitUntil(() => host.mpLobby.players.find((p) => !p.isHost).ready === true, 3000, 'гость готов к третьему матчу');
    press(host, 'enter');
    await waitUntil(() => host.gameState === 'countdown' && guest.gameState === 'countdown', 3000, 'старт третьего матча');
    host.beginPlaying();
    guest.beginPlaying();
    press(host, 'escape');
    assert.equal(host.gameState, 'match_menu');
    press(host, 'down');
    press(host, 'enter');
    assert.equal(host.screen, 'mp_lobby', 'хост вернулся в лобби');
    await waitUntil(() => guest.screen === 'mp_lobby', 3000, 'гость вернулся в лобби после отмены матча');
    assert.ok(guest.mpNotice && /Хост завершил матч/.test(guest.mpNotice.text));
    assert.equal(host.mpLobby.players.find((p) => !p.isHost).ready, false, 'готовность сброшена после отмены');
    assert.equal(guest.mpLobby.players.find((p) => !p.isHost).ready, false);

    // Хост закрывает лобби — гость автоматически возвращается в хаб с уведомлением.
    press(host, 'escape');
    assert.equal(host.screen, 'mp_hub');
    await waitUntil(() => guest.screen === 'mp_hub', 3000, 'гость вернулся в хаб после закрытия лобби');
    assert.ok(guest.mpNotice && /Хост закрыл лобби/.test(guest.mpNotice.text));

    press(guest, 'escape');
    assert.equal(guest.screen, 'menu');
    assert.equal(guest.menuIndex, 3);
    assert.equal(guest.mpDiscovery, null);
  } finally {
    host.shutdownMp();
    guest.shutdownMp();
  }
});

test('форма создания: бесконечный режим и сложность; хост не стартует один; настройки меняются в лобби', async () => {
  const udpPort = await freeUdpPort();
  const mpOptions = {
    udpPort,
    broadcastTargets: [{ address: '127.0.0.1', port: udpPort }],
    announceIntervalMs: 150,
    lobbyTtlMs: 2000,
  };
  const app = makeApp(mpOptions);
  try {
    setNickname(app, 'Тест');
    app.menuIndex = 3;
    press(app, 'enter');
    press(app, 'enter'); // создать
    assert.equal(app.screen, 'mp_create');
    press(app, 'enter'); // название -> режим
    press(app, 'right');
    assert.equal(app.mpForm.modeIndex, 1);
    press(app, 'enter'); // режим -> сложность
    press(app, 'right');
    assert.equal(app.mpForm.difficultyIndex, 2);
    press(app, 'enter'); // сложность -> макс. игроки
    press(app, 'right');
    press(app, 'right');
    assert.equal(app.mpForm.maxPlayers, 4);
    press(app, 'enter'); // макс. игроки -> пароль
    assert.equal(app.mpForm.password, '');
    press(app, 'enter'); // пароль -> кнопка
    press(app, 'enter'); // создать
    await waitUntil(() => app.screen === 'mp_lobby', 4000, 'лобби создано');
    assert.equal(app.mpLobby.mode, 'endless');
    assert.equal(app.mpLobby.difficulty, 'hard');
    assert.equal(app.mpLobby.maxPlayers, 4);
    assert.equal(app.mpLobby.hasPassword, false);
    assert.equal(app.mpLobby.hostName, 'Тест');

    // Enter без второго игрока не запускает матч, показывает уведомление.
    press(app, 'enter');
    assert.equal(app.screen, 'mp_lobby');
    assert.ok(app.mpNotice && /2 игрока/.test(app.mpNotice.text));
    assert.equal(app.mpHost.phase, 'lobby');

    // Хост меняет режим и сложность в лобби.
    app.lastNavAt = 0;
    press(app, 'right');
    assert.equal(app.mpLobby.mode, 'classic');
    press(app, 'down');
    app.lastNavAt = 0;
    press(app, 'right');
    assert.equal(app.mpLobby.difficulty, 'easy');
    press(app, 'left');
    assert.equal(app.mpLobby.difficulty, 'hard');

    // Esc из лобби закрывает его и возвращает в хаб, поиск снова работает.
    press(app, 'escape');
    assert.equal(app.screen, 'mp_hub');
    assert.ok(app.mpDiscovery);
    // Esc из формы создания возвращает в хаб.
    press(app, 'enter');
    assert.equal(app.screen, 'mp_create');
    press(app, 'escape');
    assert.equal(app.screen, 'mp_hub');
  } finally {
    app.shutdownMp();
  }
});
