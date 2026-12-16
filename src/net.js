'use strict';

/**
 * P2P-мультиплеер по локальной сети без выделенного сервера.
 *
 * - Хост создаёт TCP-сервер на эфемерном порту и каждые ~0.8 с рассылает
 *   UDP-broadcast с описанием лобби (без пароля!).
 * - Клиенты слушают фиксированный UDP-порт, автоматически видят лобби
 *   в хабе и подключаются к хосту напрямую по TCP.
 * - Протокол поверх TCP — построчный JSON (одно сообщение = одна строка).
 */

const dgram = require('dgram');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { CLASSIC_TARGET, DIFFICULTIES } = require('./tetris');

const PROTOCOL_VERSION = 1;
const DEFAULT_UDP_PORT = 41234;
const DISCOVERY_MAGIC = 'TETRIS_MP';
const MIN_PLAYERS = 2;
const MAX_PLAYERS_LIMIT = 8;
const MAX_MESSAGE_BYTES = 64 * 1024;
const COUNTDOWN_MS = 1350; // 3 шага по 450 мс — как в одиночной игре
const MAX_NAME_LEN = 16;
const MAX_LOBBY_NAME_LEN = 28;
const MAX_PASSWORD_LEN = 32;
const MAX_CHAT_LEN = 64;
const MAX_CHAT_HISTORY = 100;
const CHAT_HISTORY_ON_JOIN = 20;

function getDiscoveryPort(override) {
  const value = Number(override);
  if (Number.isInteger(value) && value > 0 && value < 65536) return value;
  const env = Number(process.env.TETRIS_MP_PORT);
  if (Number.isInteger(env) && env > 0 && env < 65536) return env;
  return DEFAULT_UDP_PORT;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/** Убирает управляющие символы, обрезает по длине (в кодовых точках) и подставляет запасное имя. */
function sanitizeText(value, maxLen, fallback = '') {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(cleaned).slice(0, maxLen).join('').trim();
  return chars || fallback;
}

/** Текст сообщения чата: без управляющих символов, лишних пробелов, с ограничением длины. */
function sanitizeChatText(value, maxLen = MAX_CHAT_LEN) {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, maxLen).join('').trim();
}

function makeUniqueName(base, taken) {
  const used = new Set(taken.map((n) => String(n).toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i += 1) {
    const suffix = ` ${i}`;
    const chars = Array.from(base);
    const trimmed = chars.slice(0, Math.max(1, MAX_NAME_LEN - suffix.length)).join('');
    const candidate = `${trimmed}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${Array.from(base).slice(0, MAX_NAME_LEN - 5).join('')} ${Date.now() % 1000}`;
}

/** Список локальных IPv4-адресов (для подсказки в хабе). */
function getLocalIPv4s() {
  const list = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      for (const info of entries || []) {
        if (info && info.family === 'IPv4' && !info.internal) list.push(info.address);
      }
    }
  } catch (error) {
    // ignore
  }
  return Array.from(new Set(list));
}

/** Широковещательные адреса всех локальных IPv4-подсетей + 255.255.255.255. */
function getBroadcastAddresses() {
  const list = ['255.255.255.255'];
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      for (const info of entries || []) {
        if (!info || info.family !== 'IPv4' || info.internal) continue;
        const ip = String(info.address).split('.').map(Number);
        const mask = String(info.netmask || '').split('.').map(Number);
        if (ip.length !== 4 || mask.length !== 4 || ip.some(Number.isNaN) || mask.some(Number.isNaN)) continue;
        const bcast = ip.map((part, i) => (part | (~mask[i] & 255)) & 255).join('.');
        list.push(bcast);
      }
    }
  } catch (error) {
    // ignore
  }
  return Array.from(new Set(list));
}

// ---------------------------------------------------------------------------
// Построчное JSON-соединение поверх TCP
// ---------------------------------------------------------------------------

class JsonConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = '';
    this.closed = false;
    this.lastSeen = Date.now();
    try {
      socket.setEncoding('utf8');
      socket.setNoDelay(true);
    } catch (error) {
      // ignore
    }
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', () => {
      // Сетевые ошибки приводят к закрытию сокета — обрабатываем событие close.
    });
    socket.on('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.emit('close');
    });
  }

  onData(chunk) {
    if (this.closed) return;
    this.buffer += chunk;
    if (this.buffer.length > MAX_MESSAGE_BYTES * 2) {
      this.close();
      return;
    }
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line && line.length <= MAX_MESSAGE_BYTES) {
        let msg = null;
        try {
          msg = JSON.parse(line);
        } catch (error) {
          msg = null;
        }
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
          this.lastSeen = Date.now();
          this.emit('message', msg);
          if (this.closed) return;
        }
      }
      idx = this.buffer.indexOf('\n');
    }
  }

  send(msg) {
    if (this.closed) return false;
    const s = this.socket;
    if (!s || s.destroyed || !s.writable) return false;
    try {
      s.write(`${JSON.stringify(msg)}\n`);
      return true;
    } catch (error) {
      return false;
    }
  }

  /** Мгновенно закрывает соединение (событие close). */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
    try {
      this.socket.destroy();
    } catch (error) {
      // ignore
    }
  }

  /** Отправляет последнее сообщение (если задано) и мягко закрывает сокет. */
  closeGracefully(msg = null, delayMs = 500) {
    if (this.closed) return;
    if (msg) this.send(msg);
    this.closed = true;
    this.emit('close');
    const s = this.socket;
    try {
      s.end();
    } catch (error) {
      // ignore
    }
    const timer = setTimeout(() => {
      try {
        s.destroy();
      } catch (error) {
        // ignore
      }
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

// ---------------------------------------------------------------------------
// UDP-обнаружение лобби
// ---------------------------------------------------------------------------

function parseLobbyPacket(buf, rinfo) {
  if (!buf || buf.length > 4096) return null;
  let msg = null;
  try {
    msg = JSON.parse(buf.toString('utf8'));
  } catch (error) {
    return null;
  }
  if (!msg || typeof msg !== 'object') return null;
  if (msg.magic !== DISCOVERY_MAGIC || msg.t !== 'lobby') return null;
  if (typeof msg.id !== 'string' || !msg.id) return null;
  const port = Number(msg.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    id: msg.id,
    name: sanitizeText(msg.name, MAX_LOBBY_NAME_LEN, 'Лобби'),
    hostName: sanitizeText(msg.hostName, MAX_NAME_LEN, 'Хост'),
    mode: msg.mode === 'endless' ? 'endless' : 'classic',
    difficulty: DIFFICULTIES[msg.difficulty] ? msg.difficulty : 'normal',
    maxPlayers: clampInt(msg.maxPlayers, MIN_PLAYERS, MAX_PLAYERS_LIMIT, MIN_PLAYERS),
    players: clampInt(msg.players, 0, MAX_PLAYERS_LIMIT, 0),
    hasPassword: Boolean(msg.hasPassword),
    address: rinfo.address,
    port,
    lastSeen: Date.now(),
  };
}

/** Слушатель UDP-анонсов лобби (для хаба). */
class LanDiscoveryListener extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = getDiscoveryPort(options.port);
    this.socket = null;
    this.closed = false;
    this.boundPort = 0;
  }

  start() {
    if (this.socket) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      sock.on('error', (error) => {
        if (!settled) {
          settled = true;
          try {
            sock.close();
          } catch (inner) {
            // ignore
          }
          reject(error);
          return;
        }
        if (!this.closed) this.emit('error', error);
      });
      sock.on('message', (buf, rinfo) => {
        if (this.closed) return;
        const info = parseLobbyPacket(buf, rinfo);
        if (info) this.emit('lobby', info);
      });
      sock.bind(this.port, '0.0.0.0', () => {
        settled = true;
        if (this.closed) {
          try {
            sock.close();
          } catch (error) {
            // ignore
          }
          resolve();
          return;
        }
        this.socket = sock;
        try {
          this.boundPort = sock.address().port;
        } catch (error) {
          this.boundPort = this.port;
        }
        resolve();
      });
    });
  }

  getPort() {
    return this.boundPort || this.port;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.close();
      } catch (error) {
        // ignore
      }
    }
  }
}

/** Рассылка UDP-анонсов лобби (у хоста). */
class LobbyAnnouncer {
  constructor(options = {}) {
    this.port = getDiscoveryPort(options.port);
    this.intervalMs = Math.max(150, Number(options.intervalMs) || 800);
    this.getInfo = options.getInfo;
    this.targets = Array.isArray(options.targets) && options.targets.length > 0 ? options.targets : null;
    this.socket = null;
    this.timer = null;
    this.stopped = false;
  }

  resolveTargets() {
    if (this.targets) return this.targets;
    return getBroadcastAddresses().map((address) => ({ address, port: this.port }));
  }

  start() {
    if (this.socket) return;
    this.stopped = false;
    let sock;
    try {
      sock = dgram.createSocket('udp4');
    } catch (error) {
      return;
    }
    this.socket = sock;
    sock.on('error', () => {
      // Сеть может быть недоступна — молча пропускаем.
    });
    sock.bind(0, '0.0.0.0', () => {
      if (this.stopped) return;
      try {
        sock.setBroadcast(true);
      } catch (error) {
        // ignore
      }
      this.announceNow();
    });
    this.timer = setInterval(() => this.announceNow(), this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  announceNow() {
    if (this.stopped || !this.socket || typeof this.getInfo !== 'function') return;
    let info;
    try {
      info = this.getInfo();
    } catch (error) {
      return;
    }
    if (!info || !info.port) return;
    const packet = Buffer.from(
      JSON.stringify({
        magic: DISCOVERY_MAGIC,
        t: 'lobby',
        v: PROTOCOL_VERSION,
        id: info.id,
        name: info.name,
        hostName: info.hostName,
        mode: info.mode,
        difficulty: info.difficulty,
        maxPlayers: info.maxPlayers,
        players: info.players,
        hasPassword: Boolean(info.hasPassword),
        port: info.port,
      }),
      'utf8',
    );
    for (const target of this.resolveTargets()) {
      try {
        this.socket.send(packet, 0, packet.length, target.port, target.address, () => {});
      } catch (error) {
        // ignore
      }
    }
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.close();
      } catch (error) {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Хост лобби
// ---------------------------------------------------------------------------

class LobbyHost extends EventEmitter {
  constructor(options = {}) {
    super();
    this.id = options.id || crypto.randomBytes(8).toString('hex');
    this.name = sanitizeText(options.name, MAX_LOBBY_NAME_LEN, 'Лобби');
    this.hostName = sanitizeText(options.hostName, MAX_NAME_LEN, 'Хост');
    this.mode = options.mode === 'endless' ? 'endless' : 'classic';
    this.maxPlayers = clampInt(options.maxPlayers, MIN_PLAYERS, MAX_PLAYERS_LIMIT, MIN_PLAYERS);
    this.password = typeof options.password === 'string' ? Array.from(options.password).slice(0, MAX_PASSWORD_LEN).join('') : '';
    this.difficulty = DIFFICULTIES[options.difficulty] ? options.difficulty : 'normal';
    this.discoveryPort = getDiscoveryPort(options.discoveryPort);
    this.broadcastTargets = Array.isArray(options.broadcastTargets) ? options.broadcastTargets : null;
    this.announceIntervalMs = options.announceIntervalMs || 800;
    this.seedSource = typeof options.seedSource === 'function'
      ? options.seedSource
      : () => crypto.randomBytes(4).readUInt32BE(0) >>> 0;

    this.players = [{ id: 'host', name: this.hostName, isHost: true, ready: true, color: 0 }];
    this.clients = new Map(); // playerId -> { conn, player }
    this.pending = new Set(); // соединения до входа в лобби
    this.nextPlayerId = 0;

    this.phase = 'lobby'; // lobby | playing
    this.game = null;
    this.gameCounter = 0;
    this.chat = [];
    this.chatCounter = 0;

    this.server = null;
    this.port = 0;
    this.announcer = null;
    this.heartbeatTimer = null;
    this.closed = false;
    this.started = false;
  }

  getLobbyInfo() {
    return {
      id: this.id,
      name: this.name,
      hostName: this.hostName,
      mode: this.mode,
      maxPlayers: this.maxPlayers,
      hasPassword: Boolean(this.password),
      port: this.port,
      difficulty: this.difficulty,
    };
  }

  getPlayers() {
    return this.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: Boolean(p.isHost),
      ready: p.isHost ? true : Boolean(p.ready),
      color: Number.isInteger(p.color) ? p.color : 0,
    }));
  }

  /** Свободный цвет (индекс палитры) для нового участника: у всех в лобби цвета разные. */
  assignColor() {
    const used = new Set(this.players.map((p) => p.color));
    for (let i = 0; i < MAX_PLAYERS_LIMIT; i += 1) {
      if (!used.has(i)) return i;
    }
    return this.players.length % MAX_PLAYERS_LIMIT;
  }

  getAddresses() {
    return getLocalIPv4s();
  }

  async start() {
    if (this.started) return { port: this.port, addresses: this.getAddresses() };
    if (this.closed) throw new Error('Лобби уже закрыто');
    await new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.onConnection(socket));
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(0, '0.0.0.0', () => {
        server.removeListener('error', onError);
        server.on('error', () => {});
        resolve();
      });
      this.server = server;
    });
    this.started = true;
    this.port = this.server.address().port;

    this.announcer = new LobbyAnnouncer({
      port: this.discoveryPort,
      intervalMs: this.announceIntervalMs,
      targets: this.broadcastTargets,
      getInfo: () => ({
        id: this.id,
        name: this.name,
        hostName: this.hostName,
        mode: this.mode,
        difficulty: this.difficulty,
        maxPlayers: this.maxPlayers,
        players: this.players.length,
        hasPassword: Boolean(this.password),
        port: this.port,
      }),
    });
    this.announcer.start();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 2500);
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();
    return { port: this.port, addresses: this.getAddresses() };
  }

  announceNow() {
    if (this.announcer) this.announcer.announceNow();
  }

  onConnection(socket) {
    if (this.closed) {
      try {
        socket.destroy();
      } catch (error) {
        // ignore
      }
      return;
    }
    if (this.pending.size >= 24) {
      try {
        socket.destroy();
      } catch (error) {
        // ignore
      }
      return;
    }
    const conn = new JsonConnection(socket);
    conn.authed = false;
    conn.playerId = null;
    conn.state = 'new';
    conn.attempts = 0;
    conn.name = 'Игрок';
    this.pending.add(conn);

    conn.on('message', (msg) => this.onMessage(conn, msg));
    conn.on('close', () => {
      this.pending.delete(conn);
      if (conn.authed && conn.playerId && !this.closed) this.dropPlayer(conn.playerId);
    });
  }

  onMessage(conn, msg) {
    if (msg.type === 'pong') return;
    if (!conn.authed) {
      if (msg.type === 'hello' && conn.state === 'new') {
        conn.name = sanitizeText(msg.name, MAX_NAME_LEN, 'Игрок');
        if (this.players.length >= this.maxPlayers) {
          conn.send({ type: 'error', code: 'full', message: 'Лобби заполнено' });
          conn.closeGracefully(null, 50);
          return;
        }
        if (this.password) {
          conn.state = 'awaiting_password';
          conn.send({ type: 'auth_required' });
          return;
        }
        this.acceptPlayer(conn, conn.name);
        return;
      }
      if (msg.type === 'auth' && conn.state === 'awaiting_password') {
        const password = typeof msg.password === 'string' ? msg.password : '';
        if (password === this.password) {
          this.acceptPlayer(conn, conn.name);
          return;
        }
        conn.attempts += 1;
        conn.send({ type: 'error', code: 'bad_password', message: 'Неверный пароль' });
        if (conn.attempts >= 5) conn.closeGracefully(null, 50);
        return;
      }
      return;
    }

    switch (msg.type) {
      case 'state':
        this.onPlayerState(conn.playerId, msg.state && typeof msg.state === 'object' ? msg.state : {});
        break;
      case 'ready':
        this.setReady(conn.playerId, Boolean(msg.ready));
        break;
      case 'leave_match':
        this.leaveMatch(conn.playerId);
        break;
      case 'chat':
        this.onClientChat(conn.playerId, msg.text);
        break;
      case 'leave':
        conn.closeGracefully(null, 50);
        break;
      default:
        break;
    }
  }

  acceptPlayer(conn, name) {
    if (this.players.length >= this.maxPlayers) {
      conn.send({ type: 'error', code: 'full', message: 'Лобби заполнено' });
      conn.closeGracefully(null, 50);
      return;
    }
    const unique = makeUniqueName(name, this.players.map((p) => p.name));
    this.nextPlayerId += 1;
    const id = `p${this.nextPlayerId}`;
    const player = { id, name: unique, isHost: false, ready: false, color: this.assignColor() };
    conn.authed = true;
    conn.playerId = id;
    conn.name = unique;
    conn.state = 'joined';
    conn.lastSeen = Date.now();
    this.pending.delete(conn);
    this.clients.set(id, { conn, player });
    this.players.push(player);

    conn.send({
      type: 'joined',
      you: { id, name: unique },
      lobby: this.getLobbyInfo(),
      players: this.getPlayers(),
      chat: this.chat.slice(-CHAT_HISTORY_ON_JOIN),
    });
    const update = { type: 'lobby_update', lobby: this.getLobbyInfo(), players: this.getPlayers() };
    this.broadcast(update, id);
    this.emitLobby();
    this.announceNow();
  }

  broadcast(msg, exceptPlayerId = null) {
    for (const [id, entry] of this.clients) {
      if (id === exceptPlayerId) continue;
      entry.conn.send(msg);
    }
  }

  emitLobby() {
    this.emit('lobby', { lobby: this.getLobbyInfo(), players: this.getPlayers() });
  }

  broadcastLobbyUpdate() {
    this.broadcast({ type: 'lobby_update', lobby: this.getLobbyInfo(), players: this.getPlayers() });
  }

  resetReady() {
    for (const p of this.players) {
      if (!p.isHost) p.ready = false;
    }
  }

  setReady(playerId, ready) {
    if (this.phase === 'playing' || this.game) return false;
    const player = this.players.find((p) => p.id === playerId && !p.isHost);
    if (!player) return false;
    const next = Boolean(ready);
    if (player.ready === next) return false;
    player.ready = next;
    this.broadcastLobbyUpdate();
    this.emitLobby();
    return true;
  }

  updateSettings(patch = {}) {
    if (this.closed || this.phase === 'playing' || this.game) return false;
    let changed = false;
    if (patch.mode !== undefined && (patch.mode === 'classic' || patch.mode === 'endless') && patch.mode !== this.mode) {
      this.mode = patch.mode;
      changed = true;
    }
    if (patch.difficulty !== undefined && DIFFICULTIES[patch.difficulty] && patch.difficulty !== this.difficulty) {
      this.difficulty = patch.difficulty;
      changed = true;
    }
    if (!changed) return false;
    this.resetReady();
    this.broadcastLobbyUpdate();
    this.emitLobby();
    this.announceNow();
    return true;
  }

  setMode(mode) {
    return this.updateSettings({ mode });
  }

  setDifficulty(difficulty) {
    return this.updateSettings({ difficulty });
  }

  // ---------- чат лобби ----------

  addChat(fromId, name, text) {
    if (this.closed) return null;
    const clean = sanitizeChatText(text);
    if (!clean) return null;
    const sender = this.players.find((p) => p.id === fromId);
    const color = sender && Number.isInteger(sender.color) ? sender.color : 0;
    this.chatCounter += 1;
    const message = {
      id: `${this.id}-${this.chatCounter}`,
      from: fromId,
      name: sanitizeText(name, MAX_NAME_LEN, 'Игрок'),
      color,
      text: clean,
      ts: Date.now(),
    };
    this.chat.push(message);
    if (this.chat.length > MAX_CHAT_HISTORY) this.chat.splice(0, this.chat.length - MAX_CHAT_HISTORY);
    this.broadcast({ type: 'chat', message });
    this.emit('chat', message);
    return message;
  }

  sendChat(text) {
    const host = this.players.find((p) => p.id === 'host');
    return this.addChat('host', host ? host.name : this.hostName, text);
  }

  onClientChat(playerId, text) {
    const player = this.players.find((p) => p.id === playerId && !p.isHost);
    if (!player) return null;
    return this.addChat(player.id, player.name, text);
  }

  /** Игрок выходит из матча в лобби, оставаясь подключённым. */
  leaveMatch(playerId) {
    const game = this.game;
    if (!game || game.ended || this.phase !== 'playing') return false;
    const player = this.players.find((p) => p.id === playerId && !p.isHost);
    if (player) player.ready = false;
    const st = game.states.get(playerId);
    if (st && !st.finished) {
      st.finished = true;
      st.outcome = 'left';
    }
    this.evaluateGame();
    this.broadcastLobbyUpdate();
    this.emitLobby();
    return true;
  }

  dropPlayer(playerId) {
    const entry = this.clients.get(playerId);
    if (!entry) return;
    this.clients.delete(playerId);
    this.players = this.players.filter((p) => p.id !== playerId);
    if (!entry.conn.closed) entry.conn.close();
    if (this.game && !this.game.ended) {
      const st = this.game.states.get(playerId);
      if (st && !st.finished) {
        st.finished = true;
        st.outcome = 'left';
      }
      if (st) this.evaluateGame();
    }
    this.broadcastLobbyUpdate();
    this.emitLobby();
    this.announceNow();
  }

  heartbeat() {
    const now = Date.now();
    for (const entry of Array.from(this.clients.values())) {
      if (now - entry.conn.lastSeen > 10000) {
        entry.conn.close();
        continue;
      }
      entry.conn.send({ type: 'ping' });
    }
    for (const conn of Array.from(this.pending)) {
      if (now - conn.lastSeen > 120000) {
        conn.close();
        continue;
      }
      conn.send({ type: 'ping' });
    }
  }

  // ---------- матч ----------

  startGame() {
    if (this.closed) return false;
    if (this.phase === 'playing' || this.game) {
      this.emit('host_error', 'Матч уже идёт');
      return false;
    }
    if (this.players.length < MIN_PLAYERS) {
      this.emit('host_error', `Нужно хотя бы ${MIN_PLAYERS} игрока`);
      return false;
    }
    if (this.players.some((p) => !p.isHost && !p.ready)) {
      this.emit('host_error', 'Не все игроки готовы');
      return false;
    }
    this.gameCounter += 1;
    const seed = this.seedSource() >>> 0;
    const states = new Map();
    for (const p of this.players) {
      states.set(p.id, {
        id: p.id,
        name: p.name,
        score: 0,
        lines: 0,
        level: 1,
        finished: false,
        outcome: null,
      });
    }
    this.phase = 'playing';
    this.game = {
      id: this.gameCounter,
      mode: this.mode,
      difficulty: this.difficulty,
      seed,
      states,
      ended: false,
    };
    const msg = {
      type: 'game_start',
      gameId: this.game.id,
      mode: this.mode,
      difficulty: this.difficulty,
      seed,
      players: this.getPlayers(),
      countdownMs: COUNTDOWN_MS,
    };
    this.broadcast(msg);
    this.emit('game_start', msg);
    return true;
  }

  updateOwnState(state) {
    this.onPlayerState('host', state || {});
  }

  onPlayerState(playerId, raw) {
    const game = this.game;
    if (!game || game.ended || this.phase !== 'playing') return;
    const st = game.states.get(playerId);
    if (!st) return;

    const score = clampInt(raw.score, 0, 1e9, st.score);
    const lines = clampInt(raw.lines, 0, 1e7, st.lines);
    const level = clampInt(raw.level, 1, 1000, st.level);
    const wantsFinished = Boolean(raw.finished) || raw.outcome === 'win' || raw.outcome === 'over' || raw.outcome === 'left';
    const outcome = raw.outcome === 'win' ? 'win' : raw.outcome === 'left' ? 'left' : wantsFinished ? 'over' : null;
    const finished = st.finished || wantsFinished;

    const changed = score !== st.score || lines !== st.lines || level !== st.level || finished !== st.finished || outcome !== st.outcome;
    if (!changed) return;

    st.score = score;
    st.lines = lines;
    st.level = level;
    st.finished = finished;
    if (finished) st.outcome = outcome;
    this.evaluateGame();
  }

  broadcastStates() {
    if (!this.game) return;
    const msg = {
      type: 'game_state',
      gameId: this.game.id,
      players: Array.from(this.game.states.values()).map((s) => ({ ...s })),
    };
    this.broadcast(msg);
    this.emit('states', msg);
  }

  evaluateGame() {
    const game = this.game;
    if (!game || game.ended) return;
    const states = Array.from(game.states.values());
    if (states.length === 0) {
      this.endGame(null, 'all_finished');
      return;
    }

    if (game.mode === 'classic') {
      let target = states.find((s) => s.outcome === 'win');
      if (!target) target = states.find((s) => s.score >= CLASSIC_TARGET);
      if (target) {
        target.finished = true;
        target.outcome = 'win';
        this.endGame(target.id, 'classic_target');
        return;
      }
    }

    const active = states.filter((s) => !s.finished);
    if (active.length === 0) {
      const best = states.slice().sort((a, b) => b.score - a.score || b.lines - a.lines)[0];
      this.endGame(best ? best.id : null, 'all_finished');
      return;
    }
    if (active.length === 1) {
      this.endGame(active[0].id, 'last_standing');
      return;
    }
    this.broadcastStates();
  }

  endGame(winnerId, reason) {
    const game = this.game;
    if (!game || game.ended) return;
    game.ended = true;
    this.phase = 'lobby';
    this.resetReady();
    const players = Array.from(game.states.values()).map((s) => {
      const isWinner = s.id === winnerId;
      return {
        id: s.id,
        name: s.name,
        score: s.score,
        lines: s.lines,
        level: s.level,
        finished: true,
        outcome: isWinner ? 'win' : s.outcome === 'left' ? 'left' : 'over',
      };
    });
    const msg = { type: 'game_over', gameId: game.id, seed: game.seed, winnerId, reason, players };
    this.game = null;
    this.broadcast(msg);
    this.emit('game_over', msg);
    this.broadcastLobbyUpdate();
    this.emitLobby();
  }

  /** Хост завершает текущий матч без итогов — все возвращаются в лобби. */
  abortMatch() {
    const game = this.game;
    if (!game || game.ended) return false;
    game.ended = true;
    this.game = null;
    this.phase = 'lobby';
    this.resetReady();
    this.broadcast({ type: 'match_aborted', gameId: game.id, reason: 'host_aborted' });
    this.broadcastLobbyUpdate();
    this.emitLobby();
    return true;
  }

  close(reason = 'host_closed') {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.announcer) {
      this.announcer.stop();
      this.announcer = null;
    }
    if (this.game) {
      this.game.ended = true;
      this.game = null;
    }
    this.phase = 'lobby';
    const notice = { type: 'lobby_closed', reason };
    for (const entry of Array.from(this.clients.values())) {
      if (!entry.conn.closed) entry.conn.closeGracefully(notice);
    }
    this.clients.clear();
    for (const conn of Array.from(this.pending)) {
      if (!conn.closed) conn.closeGracefully(notice, 100);
    }
    this.pending.clear();
    if (this.server) {
      try {
        this.server.close();
      } catch (error) {
        // ignore
      }
      this.server = null;
    }
    this.emit('closed');
  }
}

// ---------------------------------------------------------------------------
// Клиент лобби
// ---------------------------------------------------------------------------

class LobbyClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.connectTimeoutMs = Number(options.connectTimeoutMs) || 6000;
    this.conn = null;
    this.socket = null;
    this.connectTimer = null;
    this.heartbeat = null;
    this.status = 'idle'; // idle | connecting | auth_pending | joined | closed
    this.you = null;
    this.lobby = null;
    this.players = [];
    this.chat = [];
    this.pendingPassword = null;
    this.intentional = false;
    this.lastSeen = 0;
  }

  cleanupTimers() {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  connect({ address, port, name, password = null } = {}) {
    if (this.conn || this.socket) this.destroy();
    this.intentional = false;
    this.status = 'connecting';
    this.you = null;
    this.lobby = null;
    this.players = [];
    this.chat = [];
    this.pendingPassword = typeof password === 'string' ? password : null;
    this.lastSeen = Date.now();

    let socket;
    try {
      socket = net.connect({ host: address, port });
    } catch (error) {
      this.status = 'closed';
      setImmediate(() => this.emit('error', { code: 'connect_failed', message: 'Не удалось подключиться к лобби' }));
      return;
    }
    this.socket = socket;
    try {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 1000);
    } catch (error) {
      // ignore
    }

    this.connectTimer = setTimeout(() => {
      if (this.status === 'connecting' && this.socket === socket) {
        this.fail('timeout', 'Хост не отвечает');
      }
    }, this.connectTimeoutMs);
    if (typeof this.connectTimer.unref === 'function') this.connectTimer.unref();

    socket.once('connect', () => {
      if (this.socket !== socket) return;
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      const conn = new JsonConnection(socket);
      this.conn = conn;
      this.status = 'auth_pending';
      this.lastSeen = Date.now();
      conn.on('message', (msg) => {
        if (this.conn === conn) this.onMessage(msg);
      });
      conn.on('close', () => {
        if (this.conn !== conn) return;
        this.conn = null;
        this.socket = null;
        this.cleanupTimers();
        if (this.status === 'closed') return;
        this.status = 'closed';
        if (this.intentional) return;
        this.emit('closed', { reason: 'disconnected' });
      });
      conn.send({ type: 'hello', name, version: PROTOCOL_VERSION });
    });

    socket.once('error', () => {
      if (this.conn) return; // ошибку уже обработает JsonConnection через close
      if (this.socket !== socket) return;
      this.socket = null;
      this.fail('connect_failed', 'Не удалось подключиться к лобби');
    });

    this.heartbeat = setInterval(() => this.checkAlive(), 2000);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  /** Завершает подключение с ошибкой (событие error, без closed). */
  fail(code, message) {
    if (this.status === 'closed') return;
    this.status = 'closed';
    this.cleanupTimers();
    const conn = this.conn;
    const sock = this.socket;
    this.conn = null;
    this.socket = null;
    if (conn) {
      conn.removeAllListeners();
      conn.close();
    }
    if (sock) {
      try {
        sock.destroy();
      } catch (error) {
        // ignore
      }
    }
    this.emit('error', { code: code || 'error', message: message || 'Ошибка подключения' });
  }

  onMessage(msg) {
    this.lastSeen = Date.now();
    switch (msg.type) {
      case 'auth_required':
        if (this.pendingPassword !== null) {
          this.conn.send({ type: 'auth', password: this.pendingPassword });
        } else {
          this.emit('auth_required');
        }
        break;
      case 'error':
        if (msg.code === 'bad_password') {
          this.pendingPassword = null;
          this.emit('auth_failed', { message: msg.message || 'Неверный пароль' });
        } else {
          this.fail(msg.code || 'error', msg.message || 'Ошибка подключения');
        }
        break;
      case 'joined':
        this.status = 'joined';
        this.pendingPassword = null;
        this.you = msg.you || null;
        this.lobby = msg.lobby || null;
        this.players = Array.isArray(msg.players) ? msg.players : [];
        this.chat = Array.isArray(msg.chat) ? msg.chat : [];
        this.emit('joined', { you: this.you, lobby: this.lobby, players: this.players, chat: this.chat });
        break;
      case 'lobby_update':
        if (msg.lobby) this.lobby = msg.lobby;
        if (Array.isArray(msg.players)) this.players = msg.players;
        this.emit('lobby', { lobby: this.lobby, players: this.players });
        break;
      case 'game_start':
        this.emit('game_start', msg);
        break;
      case 'game_state':
        this.emit('states', msg);
        break;
      case 'game_over':
        this.emit('game_over', msg);
        break;
      case 'match_aborted':
        this.emit('match_aborted', msg);
        break;
      case 'chat':
        if (msg.message && typeof msg.message === 'object') this.emit('chat', msg.message);
        break;
      case 'lobby_closed': {
        this.intentional = true;
        this.status = 'closed';
        this.cleanupTimers();
        const conn = this.conn;
        this.conn = null;
        this.socket = null;
        if (conn) {
          conn.removeAllListeners();
          conn.close();
        }
        this.emit('closed', { reason: 'lobby_closed' });
        break;
      }
      case 'ping':
        if (this.conn) this.conn.send({ type: 'pong' });
        break;
      default:
        break;
    }
  }

  submitPassword(password) {
    if (!this.conn || this.status !== 'auth_pending') return false;
    const pw = typeof password === 'string' ? password : '';
    this.pendingPassword = pw;
    this.conn.send({ type: 'auth', password: pw });
    return true;
  }

  sendState(state) {
    if (this.status !== 'joined' || !this.conn) return false;
    return this.conn.send({ type: 'state', state });
  }

  setReady(ready) {
    if (this.status !== 'joined' || !this.conn) return false;
    return this.conn.send({ type: 'ready', ready: Boolean(ready) });
  }

  leaveMatch() {
    if (this.status !== 'joined' || !this.conn) return false;
    return this.conn.send({ type: 'leave_match' });
  }

  sendChat(text) {
    if (this.status !== 'joined' || !this.conn) return false;
    return this.conn.send({ type: 'chat', text: String(text || '') });
  }

  checkAlive() {
    if (this.status !== 'joined' && this.status !== 'auth_pending') return;
    if (Date.now() - this.lastSeen > 10000) {
      this.status = 'closed';
      this.cleanupTimers();
      const conn = this.conn;
      const sock = this.socket;
      this.conn = null;
      this.socket = null;
      if (conn) {
        conn.removeAllListeners();
        conn.close();
      }
      if (sock) {
        try {
          sock.destroy();
        } catch (error) {
          // ignore
        }
      }
      if (!this.intentional) this.emit('closed', { reason: 'timeout' });
    }
  }

  /** Покинуть лобби (мягко, чтобы хост получил сообщение leave). */
  leave() {
    this.intentional = true;
    this.status = 'closed';
    this.cleanupTimers();
    const conn = this.conn;
    this.conn = null;
    this.socket = null;
    if (conn) {
      conn.removeAllListeners();
      conn.closeGracefully({ type: 'leave' });
    }
  }

  /** Немедленно разорвать соединение без уведомления. */
  destroy() {
    this.intentional = true;
    this.status = 'closed';
    this.cleanupTimers();
    const conn = this.conn;
    const sock = this.socket;
    this.conn = null;
    this.socket = null;
    if (conn) {
      conn.removeAllListeners();
      conn.close();
    }
    if (sock) {
      try {
        sock.destroy();
      } catch (error) {
        // ignore
      }
    }
  }
}

module.exports = {
  PROTOCOL_VERSION,
  DEFAULT_UDP_PORT,
  DISCOVERY_MAGIC,
  MIN_PLAYERS,
  MAX_PLAYERS_LIMIT,
  COUNTDOWN_MS,
  MAX_NAME_LEN,
  MAX_LOBBY_NAME_LEN,
  MAX_PASSWORD_LEN,
  MAX_CHAT_LEN,
  MAX_CHAT_HISTORY,
  CHAT_HISTORY_ON_JOIN,
  getDiscoveryPort,
  sanitizeText,
  sanitizeChatText,
  makeUniqueName,
  getLocalIPv4s,
  getBroadcastAddresses,
  parseLobbyPacket,
  JsonConnection,
  LanDiscoveryListener,
  LobbyAnnouncer,
  LobbyHost,
  LobbyClient,
};
