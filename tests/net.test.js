'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LobbyHost,
  LobbyClient,
  LanDiscoveryListener,
  sanitizeText,
  makeUniqueName,
  parseLobbyPacket,
  DISCOVERY_MAGIC,
} = require('../src/net');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeoutMs = 4000, label = 'условие') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await delay(10);
  }
  throw new Error(`Таймаут ожидания: ${label}`);
}

function trackClient() {
  const client = new LobbyClient();
  const log = {
    joined: [],
    authFailed: [],
    errors: [],
    lobby: [],
    gameStart: [],
    states: [],
    gameOver: [],
    aborted: [],
    chat: [],
    closed: [],
  };
  client.on('joined', (m) => log.joined.push(m));
  client.on('auth_failed', (m) => log.authFailed.push(m));
  client.on('error', (m) => log.errors.push(m));
  client.on('lobby', (m) => log.lobby.push(m));
  client.on('game_start', (m) => log.gameStart.push(m));
  client.on('states', (m) => log.states.push(m));
  client.on('game_over', (m) => log.gameOver.push(m));
  client.on('match_aborted', (m) => log.aborted.push(m));
  client.on('chat', (m) => log.chat.push(m));
  client.on('closed', (m) => log.closed.push(m));
  return { client, log };
}

test('sanitizeText и makeUniqueName: управляющие символы, длина, уникальность', () => {
  assert.equal(sanitizeText('  \x00\x1b  Иван\nПетров  ', 16, 'Игрок'), 'Иван Петров');
  assert.equal(sanitizeText('', 16, 'Игрок'), 'Игрок');
  assert.equal(sanitizeText('ОченьДлинноеИмяИгрока', 8, 'Игрок'), 'ОченьДли');
  assert.equal(makeUniqueName('Алиса', ['Алиса']), 'Алиса 2');
  assert.equal(makeUniqueName('Алиса', ['Алиса', 'Алиса 2']), 'Алиса 3');
  assert.equal(makeUniqueName('Боб', ['Алиса']), 'Боб');
});

test('parseLobbyPacket отбрасывает мусор и не принимает пароль в анонсе', () => {
  const rinfo = { address: '192.168.1.10' };
  assert.equal(parseLobbyPacket(Buffer.from('not json'), rinfo), null);
  assert.equal(parseLobbyPacket(Buffer.from(JSON.stringify({ magic: 'X', t: 'lobby' })), rinfo), null);
  assert.equal(parseLobbyPacket(Buffer.from(JSON.stringify({ magic: DISCOVERY_MAGIC, t: 'lobby', id: 'a', port: 0 })), rinfo), null);
  const info = parseLobbyPacket(
    Buffer.from(
      JSON.stringify({
        magic: DISCOVERY_MAGIC,
        t: 'lobby',
        id: 'abc',
        name: 'Лобби',
        hostName: 'Хост',
        mode: 'endless',
        maxPlayers: 99,
        players: 2,
        hasPassword: true,
        port: 5555,
      }),
    ),
    rinfo,
  );
  assert.equal(info.address, '192.168.1.10');
  assert.equal(info.port, 5555);
  assert.equal(info.mode, 'endless');
  assert.equal(info.maxPlayers, 8);
  assert.equal(info.players, 2);
  assert.equal(info.hasPassword, true);
  assert.equal(info.password, undefined);
});

test('лобби с паролем: неверный пароль, вход, лимит игроков, лобби-обновления', async () => {
  const host = new LobbyHost({
    name: 'Тестовое лобби',
    hostName: 'Хост',
    mode: 'classic',
    maxPlayers: 2,
    password: 'secret',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const hostLobbyEvents = [];
  host.on('lobby', (m) => hostLobbyEvents.push(m));
  const { port } = await host.start();
  assert.ok(port > 0);
  assert.equal(host.getLobbyInfo().hasPassword, true);
  assert.equal('password' in host.getLobbyInfo(), false, 'пароль не должен попадать в описание лобби');

  const a = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Алиса', password: 'wrong' });
  await waitUntil(() => a.log.authFailed.length === 1, 3000, 'отказ по паролю');
  assert.equal(a.client.status, 'auth_pending');
  assert.match(a.log.authFailed[0].message, /пароль/i);

  a.client.submitPassword('secret');
  await waitUntil(() => a.log.joined.length === 1, 3000, 'вход Алисы');
  assert.equal(a.client.status, 'joined');
  assert.equal(a.log.joined[0].you.name, 'Алиса');
  assert.equal(a.log.joined[0].lobby.name, 'Тестовое лобби');
  assert.equal(a.log.joined[0].players.length, 2);

  await waitUntil(() => hostLobbyEvents.length >= 1 && hostLobbyEvents[hostLobbyEvents.length - 1].players.length === 2, 2000, 'событие лобби у хоста');

  // Третий игрок не помещается: лобби заполнено.
  const b = trackClient();
  b.client.connect({ address: '127.0.0.1', port, name: 'Боб' });
  await waitUntil(() => b.log.errors.length === 1, 3000, 'ошибка переполнения');
  assert.equal(b.log.errors[0].code, 'full');
  assert.equal(host.getPlayers().length, 2);

  // Второй игрок с тем же именем получает уникальный ник.
  const host3 = new LobbyHost({
    name: 'Тройка',
    hostName: 'Хост',
    mode: 'endless',
    maxPlayers: 3,
    password: '',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const { port: port3 } = await host3.start();
  const c = trackClient();
  c.client.connect({ address: '127.0.0.1', port: port3, name: 'Алиса' });
  await waitUntil(() => c.log.joined.length === 1, 3000, 'вход без пароля');
  assert.equal(c.client.status, 'joined');
  const d = trackClient();
  d.client.connect({ address: '127.0.0.1', port: port3, name: 'Алиса' });
  await waitUntil(() => d.log.joined.length === 1, 3000, 'вход второго игрока');
  assert.equal(d.log.joined[0].you.name, 'Алиса 2');
  assert.ok(c.log.lobby.length >= 1, 'первый игрок получает lobby_update о новом участнике');
  assert.equal(c.log.lobby[c.log.lobby.length - 1].players.length, 3);

  a.client.leave();
  host.close();
  c.client.leave();
  host3.close();
});

test('классика: первый до 1000 очков побеждает; переигровка и выход соперника', async () => {
  const host = new LobbyHost({
    name: 'Дуэль',
    hostName: 'Хост',
    mode: 'classic',
    maxPlayers: 2,
    password: '',
    seedSource: () => 123456789,
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const hostEvents = { start: [], states: [], over: [] };
  host.on('game_start', (m) => hostEvents.start.push(m));
  host.on('states', (m) => hostEvents.states.push(m));
  host.on('game_over', (m) => hostEvents.over.push(m));
  const { port } = await host.start();

  const hostError = [];
  host.on('host_error', (m) => hostError.push(m));
  assert.equal(host.startGame(), false, 'нельзя начать одному');
  assert.equal(hostError.length, 1);

  const a = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Алиса' });
  await waitUntil(() => a.log.joined.length === 1, 3000, 'вход Алисы');

  // Новый игрок автоматически «не готов»: хост не может начать матч.
  assert.equal(host.getPlayers().find((p) => !p.isHost).ready, false);
  hostError.length = 0;
  assert.equal(host.startGame(), false, 'нельзя начать, пока игрок не готов');
  assert.match(hostError[0], /готов/i);
  a.client.setReady(true);
  await waitUntil(() => host.getPlayers().find((p) => !p.isHost).ready === true, 2000, 'игрок готов');

  assert.equal(host.startGame(), true);
  assert.equal(hostEvents.start.length, 1);
  await waitUntil(() => a.log.gameStart.length === 1, 3000, 'старт матча у клиента');
  assert.equal(a.log.gameStart[0].mode, 'classic');
  assert.equal(a.log.gameStart[0].players.length, 2);
  assert.equal(a.log.gameStart[0].seed, 123456789, 'всем участникам передаётся общий сид');
  assert.equal(hostEvents.start[0].seed, a.log.gameStart[0].seed);

  // Хост шлёт прогресс, клиент — прогресс и победу.
  host.updateOwnState({ score: 300, lines: 3, level: 1, finished: false, outcome: null });
  a.client.sendState({ score: 1000, lines: 10, level: 2, finished: true, outcome: 'win' });
  await waitUntil(() => a.log.gameOver.length === 1 && hostEvents.over.length === 1, 3000, 'итоги классики');
  const over = a.log.gameOver[0];
  assert.equal(over.reason, 'classic_target');
  assert.equal(over.winnerId, a.client.you.id);
  assert.equal(over.players.length, 2);
  assert.equal(over.players.find((p) => p.id === a.client.you.id).outcome, 'win');
  assert.equal(over.players.find((p) => p.id === 'host').outcome, 'over');
  assert.equal(host.phase, 'lobby');
  // После матча готовность сбрасывается.
  assert.equal(host.getPlayers().find((p) => !p.isHost).ready, false);

  // Переигровка: клиент выбывает первым — хост побеждает.
  a.client.setReady(true);
  await waitUntil(() => host.getPlayers().find((p) => !p.isHost).ready === true, 2000, 'готов к переигровке');
  assert.equal(host.startGame(), true);
  await waitUntil(() => a.log.gameStart.length === 2, 3000, 'второй старт');
  a.client.sendState({ score: 250, lines: 2, level: 1, finished: true, outcome: 'over' });
  await waitUntil(() => a.log.gameOver.length === 2 && hostEvents.over.length === 2, 3000, 'итоги переигровки');
  assert.equal(a.log.gameOver[1].winnerId, 'host');
  assert.equal(a.log.gameOver[1].reason, 'last_standing');
  assert.equal(a.log.gameOver[1].players.find((p) => p.id === a.client.you.id).outcome, 'over');

  // В бесконечном режиме побеждает последний оставшийся.
  a.client.setReady(true);
  await waitUntil(() => host.getPlayers().find((p) => !p.isHost).ready === true, 2000, 'готов к третьему матчу');
  assert.equal(host.updateSettings({ mode: 'endless' }), true);
  await waitUntil(() => a.log.lobby.length > 0 && a.log.lobby[a.log.lobby.length - 1].lobby.mode === 'endless', 2000, 'смена режима');
  assert.equal(host.getPlayers().find((p) => !p.isHost).ready, false, 'смена настроек сбрасывает готовность');
  a.client.setReady(true);
  await waitUntil(() => host.getPlayers().find((p) => !p.isHost).ready === true, 2000, 'готов после смены режима');
  assert.equal(host.startGame(), true);
  await waitUntil(() => a.log.gameStart.length === 3, 3000, 'третий старт');
  assert.equal(a.log.gameStart[2].mode, 'endless');
  a.client.sendState({ score: 9999, lines: 40, level: 5, finished: true, outcome: 'over' });
  await waitUntil(() => a.log.gameOver.length === 3, 3000, 'итоги бесконечного');
  assert.equal(a.log.gameOver[2].winnerId, 'host');
  assert.equal(a.log.gameOver[2].reason, 'last_standing');
  assert.equal(host.phase, 'lobby');

  host.close();
  await waitUntil(() => a.log.closed.length === 1, 3000, 'уведомление о закрытии лобби');
  assert.equal(a.log.closed[0].reason, 'lobby_closed');
});

test('выход игрока во время матча: лобби обновляется, оставшийся побеждает', async () => {
  const host = new LobbyHost({
    name: 'Матч',
    hostName: 'Хост',
    mode: 'endless',
    maxPlayers: 4,
    password: '',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const hostOver = [];
  host.on('game_over', (m) => hostOver.push(m));
  const { port } = await host.start();
  const a = trackClient();
  const b = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Алиса' });
  b.client.connect({ address: '127.0.0.1', port, name: 'Боб' });
  await waitUntil(() => a.log.joined.length === 1 && b.log.joined.length === 1, 3000, 'вход двоих');
  await waitUntil(() => host.getPlayers().length === 3, 2000, 'трое в лобби');
  a.client.setReady(true);
  b.client.setReady(true);
  await waitUntil(() => host.getPlayers().filter((p) => !p.isHost && p.ready).length === 2, 2000, 'оба готовы');
  assert.equal(host.startGame(), true);
  await waitUntil(() => a.log.gameStart.length === 1 && b.log.gameStart.length === 1, 3000, 'старт');
  a.client.leave();
  await waitUntil(() => host.getPlayers().length === 2, 3000, 'лобби обновилось после выхода Алисы');
  assert.equal(hostOver.length, 0, 'пока в матче двое, игра продолжается');
  await waitUntil(() => b.log.lobby.length >= 1 && b.log.lobby[b.log.lobby.length - 1].players.length === 2, 3000, 'Боб видит обновление лобби');
  // Выбывший из-за обрыва остаётся в состоянии матча и попадёт в итоговую таблицу.
  await waitUntil(() => {
    const last = host.game && Array.from(host.game.states.values()).find((s) => s.id === a.client.you.id);
    return last && last.finished && last.outcome === 'left';
  }, 2000, 'Алиса отмечена как выбывшая');
  b.client.leave();
  await waitUntil(() => hostOver.length === 1, 3000, 'матч завершён после выхода второго соперника');
  assert.equal(hostOver[0].winnerId, 'host');
  assert.equal(hostOver[0].players.length, 3, 'в итогах все участники, включая выбывших');
  assert.equal(hostOver[0].players.find((p) => p.id === a.client.you.id).outcome, 'left');
  assert.equal(hostOver[0].players.find((p) => p.id === b.client.you.id).outcome, 'left');
  assert.equal(hostOver[0].players.find((p) => p.id === 'host').outcome, 'win');
  host.close();
});

test('хост меняет сложность и режим в лобби; общий сид; выход в лобби и отмена матча', async () => {
  const host = new LobbyHost({
    name: 'Настройки',
    hostName: 'Хост',
    mode: 'classic',
    difficulty: 'easy',
    maxPlayers: 3,
    password: '',
    seedSource: () => 0xdecafbad,
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const hostStates = [];
  const hostOver = [];
  host.on('states', (m) => hostStates.push(m));
  host.on('game_over', (m) => hostOver.push(m));
  const { port } = await host.start();
  const a = trackClient();
  const b = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Алиса' });
  b.client.connect({ address: '127.0.0.1', port, name: 'Боб' });
  await waitUntil(() => a.log.joined.length === 1 && b.log.joined.length === 1, 3000, 'вход двоих');
  assert.equal(a.log.joined[0].lobby.difficulty, 'easy');

  // Хост меняет сложность — все видят изменение, готовность сбрасывается.
  a.client.setReady(true);
  b.client.setReady(true);
  await waitUntil(() => host.getPlayers().filter((p) => !p.isHost && p.ready).length === 2, 2000, 'оба готовы');
  assert.equal(host.setDifficulty('hard'), true);
  assert.equal(host.setDifficulty('hard'), false, 'повторное значение ничего не меняет');
  await waitUntil(() => a.log.lobby.length > 0 && a.log.lobby[a.log.lobby.length - 1].lobby.difficulty === 'hard', 2000, 'клиент видит новую сложность');
  assert.equal(a.log.lobby[a.log.lobby.length - 1].players.find((p) => !p.isHost).ready, false);
  assert.equal(host.startGame(), false, 'после смены настроек нужна новая готовность');

  // Хост меняет режим.
  assert.equal(host.setMode('endless'), true);
  await waitUntil(() => b.log.lobby.length > 0 && b.log.lobby[b.log.lobby.length - 1].lobby.mode === 'endless', 2000, 'клиент видит новый режим');
  a.client.setReady(true);
  b.client.setReady(true);
  await waitUntil(() => host.getPlayers().filter((p) => !p.isHost && p.ready).length === 2, 2000, 'снова готовы');

  assert.equal(host.startGame(), true);
  await waitUntil(() => a.log.gameStart.length === 1 && b.log.gameStart.length === 1, 3000, 'старт');
  assert.equal(a.log.gameStart[0].seed, 0xdecafbad);
  assert.equal(b.log.gameStart[0].seed, 0xdecafbad);
  assert.equal(a.log.gameStart[0].difficulty, 'hard');
  assert.equal(a.log.gameStart[0].mode, 'endless');

  // Алиса выходит из матча в лобби: остаётся подключённой, но выбывает из текущего матча.
  a.client.leaveMatch();
  await waitUntil(() => {
    const p = a.log.lobby[a.log.lobby.length - 1] && a.log.lobby[a.log.lobby.length - 1].players.find((x) => x.id === a.client.you.id);
    return p && p.ready === false;
  }, 2000, 'Алиса в лобби не готова');
  await waitUntil(() => {
    const last = hostStates[hostStates.length - 1];
    const st = last && last.players.find((p) => p.id === a.client.you.id);
    return st && st.finished && st.outcome === 'left';
  }, 2000, 'Алиса выбыла из матча');
  assert.equal(hostOver.length, 0, 'хост и Боб продолжают игру');
  assert.equal(a.log.closed.length, 0, 'соединение Алисы с лобби сохранено');
  assert.equal(host.players.length, 3, 'Алиса осталась в лобби');

  // Боб выбывает — хост побеждает, в итогах все трое.
  b.client.sendState({ score: 120, lines: 1, level: 1, finished: true, outcome: 'over' });
  await waitUntil(() => hostOver.length === 1, 3000, 'итоги матча');
  assert.equal(hostOver[0].winnerId, 'host');
  assert.equal(hostOver[0].players.length, 3);
  assert.equal(hostOver[0].players.find((p) => p.id === a.client.you.id).outcome, 'left');
  assert.equal(hostOver[0].players.find((p) => p.id === b.client.you.id).outcome, 'over');

  // Новый матч и отмена хостом: все возвращаются в лобби, готовность сброшена.
  a.client.setReady(true);
  b.client.setReady(true);
  await waitUntil(() => host.getPlayers().filter((p) => !p.isHost && p.ready).length === 2, 2000, 'готовы к отмене');
  assert.equal(host.startGame(), true);
  await waitUntil(() => a.log.gameStart.length === 2 && b.log.gameStart.length === 2, 3000, 'второй старт');
  assert.equal(host.abortMatch(), true);
  await waitUntil(() => a.log.aborted.length === 1 && b.log.aborted.length === 1, 3000, 'уведомление об отмене матча');
  assert.equal(host.phase, 'lobby');
  assert.equal(a.log.aborted[0].reason, 'host_aborted');
  await waitUntil(() => host.getPlayers().filter((p) => !p.isHost && p.ready).length === 0, 2000, 'готовность сброшена после отмены');
  assert.equal(hostOver.length, 1, 'отменённый матч не создаёт итоговую таблицу');

  host.close();
  a.client.leave();
  b.client.leave();
});

test('хост сам требует пароль у любого подключившегося, даже если клиент его не передал', async () => {
  const host = new LobbyHost({
    name: 'Закрытое лобби',
    hostName: 'Хост',
    mode: 'classic',
    maxPlayers: 2,
    password: 'pw',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const { port } = await host.start();
  const a = trackClient();
  let authRequired = 0;
  a.client.on('auth_required', () => {
    authRequired += 1;
  });
  a.client.connect({ address: '127.0.0.1', port, name: 'Гость' });
  await waitUntil(() => authRequired === 1, 3000, 'запрос пароля от хоста');
  assert.equal(a.log.joined.length, 0);
  assert.equal(host.getPlayers().length, 1);
  a.client.submitPassword('pw');
  await waitUntil(() => a.log.joined.length === 1, 3000, 'вход после ввода пароля');
  assert.equal(host.getPlayers().length, 2);
  host.close();
  a.client.leave();
});

test('чат лобби: общий для всех, с никнеймом отправителя, историей и очисткой текста', async () => {
  const host = new LobbyHost({
    name: 'Чат',
    hostName: 'Хост',
    mode: 'classic',
    maxPlayers: 4,
    password: '',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const hostChat = [];
  host.on('chat', (m) => hostChat.push(m));
  const { port } = await host.start();
  const a = trackClient();
  const b = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Алиса' });
  b.client.connect({ address: '127.0.0.1', port, name: 'Алиса' });
  await waitUntil(() => a.log.joined.length === 1 && b.log.joined.length === 1, 3000, 'вход двоих');
  assert.equal(b.log.joined[0].you.name, 'Алиса 2');
  // У каждого игрока в лобби свой уникальный цвет для чата.
  const hostColor = a.log.joined[0].players.find((p) => p.id === 'host').color;
  const aColor = a.log.joined[0].players.find((p) => p.id === a.client.you.id).color;
  const bColor = b.log.joined[0].players.find((p) => p.id === b.client.you.id).color;
  assert.deepEqual([hostColor, aColor, bColor], [0, 1, 2]);

  // Хост пишет первым — сообщение получают все, включая отправителя.
  const m1 = host.sendChat('  Привет,\n всем!  ');
  assert.equal(m1.name, 'Хост');
  assert.equal(m1.text, 'Привет, всем!');
  assert.equal(m1.color, 0);
  await waitUntil(() => a.log.chat.length === 1 && b.log.chat.length === 1, 3000, 'рассылка сообщения хоста');
  assert.equal(hostChat.length, 1);
  assert.equal(a.log.chat[0].text, 'Привет, всем!');
  assert.equal(a.log.chat[0].from, 'host');
  assert.equal(b.log.chat[0].name, 'Хост');
  assert.equal(a.log.chat[0].id, b.log.chat[0].id, 'у сообщения общий идентификатор у всех');

  // Клиенты пишут под своими (уникальными) именами.
  a.client.sendChat('Я Алиса');
  b.client.sendChat('Я вторая Алиса');
  await waitUntil(() => hostChat.length === 3 && a.log.chat.length === 3 && b.log.chat.length === 3, 3000, 'сообщения клиентов');
  assert.equal(hostChat[1].name, 'Алиса');
  assert.equal(hostChat[1].from, a.client.you.id);
  assert.equal(hostChat[1].color, aColor);
  assert.equal(hostChat[2].name, 'Алиса 2');
  assert.equal(hostChat[2].text, 'Я вторая Алиса');
  assert.equal(hostChat[2].color, bColor);
  assert.equal(new Set([hostChat[0].color, hostChat[1].color, hostChat[2].color]).size, 3, 'цвета отправителей различаются');
  assert.equal(a.log.chat[2].name, 'Алиса 2');
  assert.equal(b.log.chat[1].name, 'Алиса');

  // Пустые сообщения игнорируются, длинные обрезаются.
  assert.equal(host.sendChat('   \n\t  '), null);
  a.client.sendChat('   ');
  const long = host.sendChat('я'.repeat(200));
  assert.equal(Array.from(long.text).length, 64);
  await waitUntil(() => a.log.chat.length === 4 && b.log.chat.length === 4, 3000, 'длинное сообщение');
  assert.equal(hostChat.length, 4, 'пустые сообщения не попали в чат');

  // Новый участник получает историю чата при входе.
  const c = trackClient();
  c.client.connect({ address: '127.0.0.1', port, name: 'Новичок' });
  await waitUntil(() => c.log.joined.length === 1, 3000, 'вход новичка');
  assert.equal(c.log.joined[0].chat.length, 4);
  assert.deepEqual(
    c.log.joined[0].chat.map((m) => m.name),
    ['Хост', 'Алиса', 'Алиса 2', 'Хост'],
  );
  assert.deepEqual(c.log.joined[0].chat.map((m) => m.color), [0, 1, 2, 0]);
  assert.equal(c.log.joined[0].players.find((p) => p.id === c.client.you.id).color, 3, 'новичок получает свободный цвет');
  host.close();
  a.client.leave();
  b.client.leave();
  c.client.leave();
});

test('UDP-обнаружение: хост анонсирует лобби, клиент видит его автоматически', async () => {
  const listener = new LanDiscoveryListener({ port: 0 });
  const seen = [];
  listener.on('lobby', (info) => seen.push(info));
  await listener.start();
  const udpPort = listener.getPort();
  assert.ok(udpPort > 0);

  const host = new LobbyHost({
    name: 'Сетевое лобби',
    hostName: 'Хозяин',
    mode: 'endless',
    difficulty: 'hard',
    maxPlayers: 4,
    password: 'pw',
    broadcastTargets: [{ address: '127.0.0.1', port: udpPort }],
    announceIntervalMs: 120,
  });
  const { port } = await host.start();
  const mine = () => seen.filter((x) => x.id === host.id);
  await waitUntil(() => mine().length >= 1, 3000, 'UDP-анонс лобби');
  const first = mine()[mine().length - 1];
  assert.equal(first.id, host.id);
  assert.equal(first.name, 'Сетевое лобби');
  assert.equal(first.hostName, 'Хозяин');
  assert.equal(first.mode, 'endless');
  assert.equal(first.difficulty, 'hard');
  assert.equal(first.maxPlayers, 4);
  assert.equal(first.players, 1);
  assert.equal(first.hasPassword, true);
  assert.equal(first.address, '127.0.0.1');
  assert.equal(first.port, port);

  const a = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Гость', password: 'pw' });
  await waitUntil(() => a.log.joined.length === 1, 3000, 'вход гостя');
  await waitUntil(() => mine().some((x) => x.players === 2), 3000, 'анонс обновил число игроков');

  host.close();
  a.client.leave();
  await delay(250);
  const countAfterClose = mine().length;
  await delay(400);
  assert.equal(mine().length, countAfterClose, 'после закрытия лобби анонсы прекращаются');
  listener.close();
});

test('защита от перебора пароля: после 5 неверных попыток соединение закрывается', async () => {
  const host = new LobbyHost({
    name: 'Защита',
    hostName: 'Хост',
    mode: 'classic',
    maxPlayers: 2,
    password: 'right',
    broadcastTargets: [{ address: '127.0.0.1', port: 1 }],
    announceIntervalMs: 5000,
  });
  const { port } = await host.start();
  const a = trackClient();
  a.client.connect({ address: '127.0.0.1', port, name: 'Гость', password: 'bad' });
  for (let i = 0; i < 4; i += 1) {
    await waitUntil(() => a.log.authFailed.length === i + 1, 2000, `отказ ${i + 1}`);
    a.client.submitPassword('bad');
  }
  await waitUntil(() => a.log.authFailed.length === 5, 2000, 'пятый отказ');
  await waitUntil(() => a.log.closed.length === 1, 3000, 'закрытие после перебора');
  host.close();
});
