'use strict';

const { Game, makeRng, DIFFICULTY_ORDER, DIFFICULTIES, MODES, PIECE_COLORS } = require('./tetris');
const storage = require('./storage');
const runtime = require('./runtime');
const APP_VERSION = require('../package.json').version;
const { AudioClient } = require('./audio');
const { KeyState } = require('./keys');
const { Canvas, Terminal } = require('./tui');
const { renderApp, WIDTH, HEIGHT, P, COUNTDOWN_STEP_MS, START_FLASH_MS, TOAST_MS, fmtInt } = require('./render');
const {
  LobbyHost,
  LobbyClient,
  LanDiscoveryListener,
  getLocalIPv4s,
  sanitizeText,
  sanitizeChatText,
  MAX_NAME_LEN,
  MAX_LOBBY_NAME_LEN,
  MAX_PASSWORD_LEN,
  MAX_CHAT_LEN,
} = require('./net');

const ROOT_DIR = runtime.getRootDir();
const MENU_COUNT = 6;
const MENU_MP = 3;
const MENU_SETTINGS = 4;
const MENU_EXIT = 5;
const SETTINGS_COUNT = 8;
const SETTINGS_KEYS = ['music', 'sfx', 'volume', 'nickname', 'ghost', 'grid', 'repeatDelay', 'reset'];
const MOVE_REPEAT_RATE_MS = 50;
const MP_LOBBY_TTL_MS = 3600;
const MP_CREATE_FIELDS = 6;
const MP_LOBBY_NAME_MAX = 24;
const MP_PASSWORD_MAX = 16;

const LINE_NAMES = ['', 'ЛИНИЯ', 'ДВОЙКА', 'ТРОЙКА', 'ТЕТРИС'];

// ---------------------------------------------------------------------------
// Разбор сырого ввода терминала
// ---------------------------------------------------------------------------

class KeyDecoder {
  constructor(onKey) {
    this.onKey = onKey;
    this.buf = '';
    this.escTimer = null;
  }

  feed(chunk) {
    this.buf += chunk.toString('utf8');
    this.process(false);
  }

  clear() {
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
    this.buf = '';
  }

  scheduleFlush(ms) {
    if (this.escTimer) clearTimeout(this.escTimer);
    this.escTimer = setTimeout(() => {
      this.escTimer = null;
      this.process(true);
    }, ms);
    if (typeof this.escTimer.unref === 'function') this.escTimer.unref();
  }

  emit(name, ch = '') {
    this.onKey(name, ch);
  }

  emitEscape(seq) {
    if (seq.endsWith('~')) {
      const num = seq.slice(2, -1);
      if (num === '5') this.emit('pageup');
      else if (num === '6') this.emit('pagedown');
      else if (num === '1' || num === '7') this.emit('home');
      else if (num === '4' || num === '8') this.emit('end');
      return;
    }
    const last = seq[seq.length - 1];
    const code = last.charCodeAt(0);
    if (code >= 0x40 && code <= 0x7e) {
      const map = {
        A: 'up',
        B: 'down',
        C: 'right',
        D: 'left',
        H: 'home',
        F: 'end',
        Z: 'backtab',
      };
      if (map[last]) {
        this.emit(map[last]);
        return;
      }
    }
    // Неизвестные последовательности (F-клавиши, PgUp/PgDn и т.п.) игнорируем.
  }

  process(force) {
    while (this.buf.length > 0) {
      const s = this.buf;

      if (s[0] === '\x1b') {
        if (s.length === 1) {
          if (force) {
            this.buf = '';
            this.emit('escape');
            return;
          }
          this.scheduleFlush(25);
          return;
        }
        if (s[1] === '[' || s[1] === 'O') {
          let j = 2;
          while (j < s.length) {
            const code = s.charCodeAt(j);
            if (code >= 0x40 && code <= 0x7e) break;
            j += 1;
          }
          if (j >= s.length) {
            if (force) {
              // Незавершённая последовательность: считаем ESC отдельным нажатием.
              this.buf = s.slice(1);
              this.emit('escape');
              continue;
            }
            this.scheduleFlush(35);
            return;
          }
          const seq = s.slice(0, j + 1);
          this.buf = s.slice(j + 1);
          this.emitEscape(seq);
          continue;
        }
        // ESC + обычный символ (например, Alt+...): трактуем ESC как Escape.
        this.buf = s.slice(1);
        this.emit('escape');
        continue;
      }

      // Обычный символ (UTF-8 уже декодирован).
      const cp = s.codePointAt(0);
      const ch = String.fromCodePoint(cp);
      this.buf = s.slice(ch.length);

      if (ch === '\r' || ch === '\n') this.emit('enter');
      else if (ch === ' ') this.emit('space');
      else if (ch === '\x03') this.emit('ctrl+c');
      else if (ch === '\x7f' || ch === '\b') this.emit('backspace');
      else if (ch === '\t') this.emit('tab');
      else this.emit('char', ch);
    }
  }
}

// ---------------------------------------------------------------------------
// Приложение
// ---------------------------------------------------------------------------

class App {
  constructor(options = {}) {
    this.rootDir = ROOT_DIR;
    this.version = APP_VERSION;
    this.terminal = options.terminal || new Terminal(process.stdout);
    this.canvas = new Canvas(WIDTH, HEIGHT);
    this.audio = options.audio || new AudioClient(runtime.getResources());
    this.keyState = options.keyState || null;
    if (this.keyState && typeof this.keyState.on === 'function') {
      this.keyState.on('left_up', () => this.handleArrowRelease(-1));
      this.keyState.on('right_up', () => this.handleArrowRelease(1));
      this.keyState.on('unavailable', () => this.stopMoveHold());
    }

    this.settings = storage.loadSettings();
    this.scores = storage.loadScores();

    this.screen = 'menu';
    this.menuIndex = 0;
    this.difficultyIndex = Math.max(0, DIFFICULTY_ORDER.indexOf(this.settings.difficulty));
    this.modeIndex = 0;
    this.settingsIndex = 0;
    this.settingsEditing = false;
    this.settingsEditBackup = '';
    this.settingsEditError = '';
    this.lastVolume = this.settings.volume > 0 ? this.settings.volume : 70;

    this.game = null;
    this.gameState = null;
    this.countdownRemaining = 0;
    this.lastCountdownDigit = 3;
    this.startFlashUntil = 0;
    this.scoreFlashUntil = 0;
    this.pauseIndex = 0;
    this.resultsIndex = 0;
    this.result = null;
    this.toast = null;
    this.trail = null;

    // Мультиплеер (локальная сеть, P2P).
    this.mpOptions = options.mpOptions || {};
    this.mpDiscovery = null;
    this.mpLobbies = [];
    this.mpSelected = 0;
    this.mpNotice = null;
    this.mpAddresses = getLocalIPv4s();
    this.mpForm = null;
    this.mpJoin = null;
    this.mpLobby = null;
    this.mpMatch = null;
    this.mpHost = null;
    this.mpClient = null;
    this.mpLobbyCursor = 0;
    this.mpMenuIndex = 0;
    this.mpMenuReturnState = 'playing';
    this.mpChat = [];
    this.mpChatInput = null;
    this.mpChatScroll = 0;

    this.now = Date.now();
    this.lastTickAt = this.now;
    this.lastNavAt = 0;
    this.lastConfirmAt = 0;
    this.spaceLastAt = 0;
    this.spaceRepeatActive = false;
    this.spaceHadFirst = false;
    this.moveHold = { dir: 0, nextRepeatAt: 0 };

    this.running = false;
    this.quitting = false;
    this.timer = null;
    this.keys = new KeyDecoder((name, ch) => this.onKey(name, ch));

    this.onData = (chunk) => this.keys.feed(chunk);
    this.onResize = () => this.handleResize();
    this.onStdinEnd = () => this.quit(0);
  }

  // ---------- жизненный цикл ----------

  start() {
    this.running = true;
    this.terminal.enter();

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this.onData);
    process.stdin.on('end', this.onStdinEnd);
    process.stdout.on('resize', this.onResize);

    this.lastTickAt = Date.now();
    this.syncAudio();
    this.timer = setInterval(() => this.tick(), 16);
  }

  cleanup() {
    if (this.cleaningUp) return;
    this.cleaningUp = true;
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.keys.clear();
    try {
      process.stdin.removeListener('data', this.onData);
      process.stdin.removeListener('end', this.onStdinEnd);
    } catch (error) {
      // ignore
    }
    try {
      process.stdout.removeListener('resize', this.onResize);
    } catch (error) {
      // ignore
    }
    try {
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') process.stdin.setRawMode(false);
      process.stdin.pause();
    } catch (error) {
      // ignore
    }
    this.stopMoveHold();
    if (this.keyState && typeof this.keyState.dispose === 'function') this.keyState.dispose();
    this.shutdownMp();
    this.audio.dispose();
  }

  quit(code = 0) {
    if (this.quitting) return;
    this.quitting = true;
    this.cleanup();
    this.terminal.leave();
    process.exit(code);
  }

  // ---------- звук ----------

  currentTrack() {
    if (
      this.screen === 'game' &&
      (this.gameState === 'countdown' || this.gameState === 'playing' || this.gameState === 'paused' || this.gameState === 'match_menu')
    ) {
      return 'music_game';
    }
    return 'music_menu';
  }

  syncAudio() {
    const duck = this.gameState === 'paused' && !this.mpMatch ? 0.45 : 1;
    this.audio.applyMusic(this.settings, this.currentTrack(), duck);
  }

  playSfx(name, gain = 1, minIntervalMs = 0) {
    if (!this.settings.sfx) return;
    const scaled = gain * (this.settings.volume / 100);
    if (scaled <= 0) return;
    this.audio.sfx(name, scaled, minIntervalMs);
  }

  // ---------- основной цикл ----------

  tick() {
    if (!this.running) return;
    const now = Date.now();
    const dt = Math.min(100, Math.max(0, now - this.lastTickAt));
    this.lastTickAt = now;
    this.now = now;

    if (this.screen === 'game') {
      if (this.gameState === 'countdown') {
        this.countdownRemaining -= dt;
        if (this.countdownRemaining > 0) {
          const digit = Math.max(1, Math.min(3, Math.ceil(this.countdownRemaining / COUNTDOWN_STEP_MS)));
          if (digit !== this.lastCountdownDigit) {
            this.lastCountdownDigit = digit;
            this.playSfx('countdown', 0.72);
          }
        } else {
          this.beginPlaying();
        }
      } else if (this.gameState === 'playing' || (this.mpMatch && this.gameState === 'match_menu')) {
        // В сетевом матче игра идёт даже при открытом меню выхода — паузы нет.
        if (this.gameState === 'playing') this.updateMoveRepeat(now);
        this.game.update(dt);
        this.handleGameEvents(this.game.drainEvents());
        if (this.mpMatch) this.syncMpState();
      }
    }

    if (this.screen === 'mp_hub') this.pruneMpLobbies();

    this.syncAudio();
    this.render();
  }

  render() {
    if (!this.running) return;
    this.now = Date.now();
    this.terminal.updateSize();
    if (this.terminal.cols < WIDTH || this.terminal.rows < HEIGHT) {
      this.terminal.renderNotice(WIDTH, HEIGHT);
      return;
    }
    renderApp(this.canvas, this);
    this.terminal.render(this.canvas);
  }

  handleResize() {
    if (!this.running) return;
    this.terminal.updateSize();
    this.terminal.invalidate(true);
    const tooSmall = this.terminal.cols < WIDTH || this.terminal.rows < HEIGHT;
    if (tooSmall && this.screen === 'game' && this.gameState === 'playing' && !this.mpMatch) {
      this.pauseGame();
    }
    this.render();
  }

  // ---------- ввод ----------

  onKey(name, ch) {
    if (!this.running) return;
    if (name === 'ctrl+c') {
      this.quit(0);
      return;
    }
    if (name === 'left_up' || name === 'right_up') {
      this.handleArrowRelease(name === 'left_up' ? -1 : 1);
      return;
    }
    if (name !== 'left' && name !== 'right') this.stopMoveHold();
    this.now = Date.now();
    switch (this.screen) {
      case 'menu':
        this.onMenuKey(name, ch);
        break;
      case 'difficulty':
        this.onDifficultyKey(name, ch);
        break;
      case 'mode':
        this.onModeKey(name, ch);
        break;
      case 'settings':
        this.onSettingsKey(name, ch);
        break;
      case 'records':
        this.onRecordsKey(name, ch);
        break;
      case 'game':
        this.onGameKey(name, ch);
        break;
      case 'mp_hub':
        this.onMpHubKey(name, ch);
        break;
      case 'mp_create':
        this.onMpCreateKey(name, ch);
        break;
      case 'mp_password':
        this.onMpPasswordKey(name, ch);
        break;
      case 'mp_lobby':
        this.onMpLobbyKey(name, ch);
        break;
      default:
        break;
    }
  }

  navAllowed() {
    const now = Date.now();
    if (now - this.lastNavAt < 70) return false;
    this.lastNavAt = now;
    return true;
  }

  confirmAllowed() {
    const now = Date.now();
    if (now - this.lastConfirmAt < 150) return false;
    this.lastConfirmAt = now;
    return true;
  }

  static isConfirm(name) {
    return name === 'enter' || name === 'space';
  }

  static isChar(ch, ...letters) {
    if (!ch) return false;
    const lower = ch.toLowerCase();
    return letters.includes(lower);
  }

  // ---------- главное меню ----------

  onMenuKey(name, ch) {
    void ch;
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.menuIndex = (this.menuIndex + delta + MENU_COUNT) % MENU_COUNT;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }

    if (name === 'left' || name === 'right') {
      if (this.menuIndex !== 1) return;
      if (!this.navAllowed()) return;
      this.cycleDifficulty(name === 'left' ? -1 : 1);
      return;
    }

    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      this.activateMenuItem();
    }
  }

  cycleDifficulty(delta) {
    const index = DIFFICULTY_ORDER.indexOf(this.settings.difficulty);
    const next = (index + delta + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length;
    this.settings.difficulty = DIFFICULTY_ORDER[next];
    this.difficultyIndex = next;
    this.settings = storage.saveSettings(this.settings);
    this.playSfx('ui_move', 0.68);
  }

  activateMenuItem() {
    switch (this.menuIndex) {
      case 0:
        this.playSfx('ui_select', 0.82);
        this.openMode(0);
        break;
      case 1:
        this.playSfx('ui_select', 0.82);
        this.openDifficulty();
        break;
      case 2:
        this.playSfx('ui_select', 0.82);
        this.screen = 'records';
        this.scores = storage.loadScores();
        break;
      case 3:
        this.playSfx('ui_select', 0.82);
        this.openMpHub();
        break;
      case MENU_SETTINGS:
        this.playSfx('ui_select', 0.82);
        this.openSettings();
        break;
      case MENU_EXIT:
        this.quit(0);
        break;
      default:
        break;
    }
  }

  openMode(index = 0) {
    this.screen = 'mode';
    this.modeIndex = Math.max(0, Math.min(1, index));
    this.lastNavAt = 0;
    this.terminal.invalidate(false);
  }

  openDifficulty() {
    this.screen = 'difficulty';
    this.difficultyIndex = Math.max(0, DIFFICULTY_ORDER.indexOf(this.settings.difficulty));
    this.lastNavAt = 0;
    this.terminal.invalidate(false);
  }

  openSettings() {
    this.screen = 'settings';
    this.settingsIndex = 0;
    this.settingsEditing = false;
    this.settingsEditError = '';
    this.lastNavAt = 0;
    this.terminal.invalidate(false);
  }

  goMenu(menuIndex = 0) {
    this.stopMoveHold();
    this.shutdownMp();
    this.settingsEditing = false;
    this.settingsEditError = '';
    this.mpLobby = null;
    this.mpMatch = null;
    this.mpJoin = null;
    this.mpForm = null;
    this.mpSelected = 0;
    this.mpChat = [];
    this.mpChatInput = null;
    this.mpChatScroll = 0;
    this.screen = 'menu';
    this.menuIndex = menuIndex;
    this.game = null;
    this.gameState = null;
    this.result = null;
    this.toast = null;
    this.trail = null;
    this.lastNavAt = 0;
    this.syncAudio();
    this.terminal.invalidate(false);
  }

  // ---------- выбор сложности ----------

  onDifficultyKey(name, ch) {
    void ch;
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.7);
      this.goMenu(1);
      return;
    }
    if (name === 'left' || name === 'right') {
      if (!this.navAllowed()) return;
      const delta = name === 'left' ? -1 : 1;
      this.difficultyIndex = (this.difficultyIndex + delta + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length;
      this.playSfx('ui_move', 0.65);
      return;
    }
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      const prev = this.settings.difficulty;
      const key = DIFFICULTY_ORDER[this.difficultyIndex];
      this.settings.difficulty = key;
      this.settings = storage.saveSettings(this.settings);
      if (key === prev) this.playSfx('ui_select', 0.8);
      else this.playSfx('ui_select', 0.86);
      this.goMenu(1);
    }
  }

  // ---------- выбор режима ----------

  onModeKey(name, ch) {
    void ch;
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.7);
      this.goMenu(0);
      return;
    }
    if (name === 'left' || name === 'right' || name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'left' || name === 'up' ? -1 : 1;
      this.modeIndex = (this.modeIndex + delta + 2) % 2;
      this.playSfx('ui_move', 0.65);
      return;
    }
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      const mode = this.modeIndex === 0 ? 'classic' : 'endless';
      this.startGame(mode);
    }
  }

  // ---------- настройки ----------

  onSettingsKey(name, ch) {
    if (this.settingsEditing) {
      this.onSettingsEditKey(name, ch);
      return;
    }
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.7);
      this.goMenu(MENU_SETTINGS);
      return;
    }
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.settingsIndex = (this.settingsIndex + delta + SETTINGS_COUNT) % SETTINGS_COUNT;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    if (name === 'left' || name === 'right') {
      if (!this.navAllowed()) return;
      const delta = name === 'left' ? -1 : 1;
      this.adjustSetting(this.settingsIndex, delta);
      return;
    }
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      this.activateSetting(this.settingsIndex);
    }
  }

  onSettingsEditKey(name, ch) {
    if (name === 'escape') {
      this.settings.nickname = this.settingsEditBackup;
      this.settingsEditing = false;
      this.settingsEditError = '';
      this.playSfx('ui_back', 0.7);
      return;
    }
    if (name === 'enter') {
      const raw = String(this.settings.nickname || '');
      const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!cleaned) {
        // Пустой никнейм сохранять нельзя — остаёмся в режиме ввода.
        this.settingsEditError = 'Никнейм не может быть пустым';
        this.playSfx('ui_back', 0.7);
        return;
      }
      this.settings.nickname = storage.normalizeNickname(cleaned);
      this.settingsEditing = false;
      this.settingsEditError = '';
      this.commitSettings();
      this.playSfx('ui_select', 0.8);
      return;
    }
    if (name === 'backspace') {
      const chars = Array.from(this.settings.nickname || '');
      if (chars.length > 0) {
        chars.pop();
        this.settings.nickname = chars.join('');
        this.settingsEditError = '';
        this.playSfx('ui_move', 0.4, 30);
      }
      return;
    }
    let char = '';
    if (name === 'char') char = ch || '';
    else if (name === 'space') char = ' ';
    else return;
    if (!char) return;
    const cp = char.codePointAt(0);
    if (cp < 0x20 || cp === 0x7f) return;
    const chars = Array.from(this.settings.nickname || '');
    if (chars.length >= storage.NICKNAME_MAX_LEN) return;
    chars.push(char);
    this.settings.nickname = chars.join('');
    this.settingsEditError = '';
    this.playSfx('ui_move', 0.35, 35);
  }

  commitSettings() {
    this.settings = storage.saveSettings(this.settings);
    this.difficultyIndex = Math.max(0, DIFFICULTY_ORDER.indexOf(this.settings.difficulty));
    this.syncAudio();
  }

  adjustSetting(index, delta) {
    const key = SETTINGS_KEYS[index];

    if (key === 'nickname') return;

    if (key === 'volume') {
      const before = this.settings.volume;
      const next = storage.clampVolume(before + delta * 5);
      if (next === before) return;
      this.settings.volume = next;
      if (next > 0) this.lastVolume = next;
      this.commitSettings();
      this.playSfx('ui_move', 0.7);
      return;
    }

    if (key === 'repeatDelay') {
      const before = storage.clampRepeatDelay(this.settings.repeatDelay);
      const next = storage.clampRepeatDelay(before + delta * storage.REPEAT_DELAY_STEP);
      if (next === before) return;
      this.settings.repeatDelay = next;
      this.commitSettings();
      this.playSfx('ui_move', 0.7);
      return;
    }

    if (key === 'reset') return;

    // Булевы настройки: любое направление переключает значение.
    this.toggleSetting(key);
  }

  activateSetting(index) {
    const key = SETTINGS_KEYS[index];

    if (key === 'reset') {
      this.settings = storage.saveSettings(Object.assign({}, storage.DEFAULT_SETTINGS));
      this.lastVolume = this.settings.volume;
      this.difficultyIndex = Math.max(0, DIFFICULTY_ORDER.indexOf(this.settings.difficulty));
      this.settingsEditing = false;
      this.settingsEditError = '';
      this.commitSettings();
      this.playSfx('ui_select', 0.85);
      return;
    }

    if (key === 'nickname') {
      this.settingsEditBackup = this.settings.nickname;
      this.settingsEditing = true;
      this.settingsEditError = '';
      this.playSfx('ui_select', 0.8);
      return;
    }

    if (key === 'volume') {
      if (this.settings.volume === 0) {
        this.settings.volume = this.lastVolume || 70;
      } else {
        this.lastVolume = this.settings.volume;
        this.settings.volume = 0;
      }
      this.commitSettings();
      this.playSfx('ui_unpause', 0.75);
      return;
    }

    if (key === 'repeatDelay') {
      const next = storage.DEFAULT_REPEAT_DELAY;
      if (storage.clampRepeatDelay(this.settings.repeatDelay) !== next) {
        this.settings.repeatDelay = next;
        this.commitSettings();
      }
      this.playSfx('ui_select', 0.8);
      return;
    }

    this.toggleSetting(key);
  }

  toggleSetting(key) {
    this.settings[key] = !this.settings[key];
    this.commitSettings();
    if (key === 'sfx' && this.settings.sfx) this.playSfx('ui_select', 0.85);
    else this.playSfx('ui_move', 0.7);
  }

  // ---------- рекорды ----------

  onRecordsKey(name, ch) {
    void ch;
    if (name === 'escape' || name === 'backspace' || App.isConfirm(name)) {
      if (App.isConfirm(name) && !this.confirmAllowed()) return;
      this.playSfx('ui_back', 0.7);
      this.goMenu(2);
    }
  }

  // ---------- игра ----------

  getRepeatDelayMs() {
    return storage.clampRepeatDelay(this.settings.repeatDelay);
  }

  hasArrowHoldSupport() {
    return Boolean(this.keyState && this.keyState.available);
  }

  handleArrowRelease(dir) {
    if (this.moveHold && this.moveHold.dir === dir) this.stopMoveHold();
  }

  stopMoveHold() {
    if (!this.moveHold) this.moveHold = { dir: 0, nextRepeatAt: 0 };
    this.moveHold.dir = 0;
    this.moveHold.nextRepeatAt = 0;
  }

  moveHorizontal(dir) {
    if (!this.game || this.gameState !== 'playing') return false;
    const moved = this.game.move(dir);
    if (moved) {
      this.handleGameEvents(this.game.drainEvents());
      if (this.mpMatch) this.syncMpState();
    }
    return moved;
  }

  handleHorizontalKey(dir, now) {
    if (this.gameState !== 'playing' || !this.game) return;
    const hold = this.moveHold;
    // Повторные keydown-события от ОС для уже удерживаемой стрелки игнорируем:
    // темп и задержку задаёт updateMoveRepeat с настройкой пользователя.
    if (hold.dir === dir) return;
    hold.dir = dir;
    hold.nextRepeatAt = now + this.getRepeatDelayMs();
    this.moveHorizontal(dir);
  }

  updateMoveRepeat(now) {
    const hold = this.moveHold;
    if (!hold || !hold.dir) return;
    if (this.screen !== 'game' || this.gameState !== 'playing' || !this.game) {
      this.stopMoveHold();
      return;
    }
    if (now < hold.nextRepeatAt) return;
    this.moveHorizontal(hold.dir);
    hold.nextRepeatAt = now + MOVE_REPEAT_RATE_MS;
  }

  startGame(mode) {
    const difficulty = this.settings.difficulty;
    this.stopMoveHold();
    this.mpMatch = null;
    this.game = new Game({ mode, difficulty });
    this.screen = 'game';
    this.gameState = 'countdown';
    this.result = null;
    this.toast = null;
    this.trail = null;
    this.pauseIndex = 0;
    this.resultsIndex = 0;
    this.startFlashUntil = 0;
    this.scoreFlashUntil = 0;
    this.countdownRemaining = COUNTDOWN_STEP_MS * 3;
    this.lastCountdownDigit = 3;
    this.spaceLastAt = 0;
    this.spaceRepeatActive = false;
    this.spaceHadFirst = false;
    this.now = Date.now();
    this.lastTickAt = this.now;
    this.syncAudio();
    this.playSfx('countdown', 0.72);
    this.terminal.invalidate(false);
    this.render();
  }

  beginPlaying() {
    if (!this.game || this.gameState !== 'countdown') return;
    this.gameState = 'playing';
    this.game.start();
    const now = Date.now();
    this.startFlashUntil = now + START_FLASH_MS;
    this.lastTickAt = now;
    this.playSfx('go', 0.86);
    this.handleGameEvents(this.game.drainEvents());
    if (this.mpMatch) this.syncMpState(true);
  }

  pauseGame() {
    if (this.mpMatch) return;
    if (!this.game || this.gameState !== 'playing') return;
    this.stopMoveHold();
    this.gameState = 'paused';
    this.pauseIndex = 0;
    this.playSfx('ui_pause', 0.8);
    this.syncAudio();
  }

  resumeGame() {
    if (this.gameState !== 'paused') return;
    this.gameState = 'playing';
    this.pauseIndex = 0;
    this.lastTickAt = Date.now();
    this.now = this.lastTickAt;
    this.playSfx('ui_unpause', 0.8);
    this.syncAudio();
  }

  showToast(text, color) {
    this.toast = { text, color, until: Date.now() + TOAST_MS };
  }

  isSpaceRepeat(now) {
    const gap = now - this.spaceLastAt;
    if (this.spaceRepeatActive) {
      if (gap > 180) {
        this.spaceRepeatActive = false;
      } else {
        this.spaceLastAt = now;
        return true;
      }
    }
    this.spaceLastAt = now;
    if (this.spaceHadFirst && gap < 110) {
      this.spaceRepeatActive = true;
      return true;
    }
    this.spaceHadFirst = true;
    return false;
  }

  onGameKey(name, ch) {
    if (name === 'ctrl+c') {
      this.quit(0);
      return;
    }

    if (this.gameState === 'countdown') {
      // Обратный отсчёт короткий; прерывать его не нужно.
      return;
    }

    if (this.gameState === 'match_menu') {
      this.onMpMenuKey(name, ch);
      return;
    }

    if (this.gameState === 'paused') {
      this.onPauseKey(name, ch);
      return;
    }

    if (this.gameState === 'results') {
      if (this.mpMatch) this.onMpResultsKey(name, ch);
      else this.onResultsKey(name, ch);
      return;
    }

    if (this.gameState === 'mp_wait') {
      // Игрок уже финишировал, но может открыть меню выхода из матча.
      if (name === 'escape' || App.isChar(ch, 'p', 'з')) {
        if (this.mpMatch) this.openMpMenu();
      }
      return;
    }

    if (this.gameState !== 'playing' || !this.game) return;

    if (name === 'escape' || App.isChar(ch, 'p', 'з')) {
      if (this.mpMatch) this.openMpMenu();
      else this.pauseGame();
      return;
    }

    if (name === 'left' || name === 'right') {
      const dir = name === 'left' ? -1 : 1;
      // Если доступен KeyHost (события отпускания стрелок), задержку и
      // автоповтор ведёт приложение. Без него сохраняем прежнее поведение
      // (движение по повторным событиям клавиатуры от ОС).
      if (this.hasArrowHoldSupport()) this.handleHorizontalKey(dir, this.now);
      else this.moveHorizontal(dir);
      return;
    }

    if (name === 'up' || App.isChar(ch, 'x', 'ч')) {
      this.game.rotate(1);
    } else if (App.isChar(ch, 'z', 'я')) {
      this.game.rotate(-1);
    } else if (name === 'down') {
      this.game.softDropStep();
    } else if (name === 'space') {
      if (!this.isSpaceRepeat(Date.now())) this.game.hardDrop();
    } else {
      return;
    }

    this.handleGameEvents(this.game.drainEvents());
    if (this.mpMatch) this.syncMpState();
  }

  onPauseKey(name, ch) {
    if (name === 'escape' || App.isChar(ch, 'p', 'з')) {
      this.resumeGame();
      return;
    }
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.pauseIndex = (this.pauseIndex + delta + 3) % 3;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    // Только Enter: пробел в игре — жёсткий сброс, его случайный «хвост» не должен
    // выбирать пункт меню паузы.
    if (name === 'enter') {
      if (!this.confirmAllowed()) return;
      if (this.pauseIndex === 0) {
        this.resumeGame();
      } else if (this.pauseIndex === 1) {
        const mode = this.game ? this.game.mode : 'classic';
        this.playSfx('ui_select', 0.82);
        this.startGame(mode);
      } else {
        this.playSfx('ui_back', 0.72);
        this.goMenu(0);
      }
      return;
    }
    if (App.isChar(ch, 'r', 'к')) {
      const mode = this.game ? this.game.mode : 'classic';
      this.playSfx('ui_select', 0.82);
      this.startGame(mode);
    }
  }

  onResultsKey(name, ch) {
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.7);
      this.goMenu(0);
      return;
    }
    if (App.isChar(ch, 'r', 'к')) {
      this.playSfx('ui_select', 0.82);
      this.startGame(this.result ? this.result.mode : 'classic');
      return;
    }
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.resultsIndex = (this.resultsIndex + delta + 3) % 3;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    // Только Enter: пробел — игровая клавиша жёсткого сброса; если игрок ещё
    // удерживает или дожимает её в момент поражения, партия не должна мгновенно
    // перезапуститься за спиной у результата.
    if (name === 'enter') {
      if (!this.confirmAllowed()) return;
      if (this.resultsIndex === 0) {
        this.playSfx('ui_select', 0.82);
        this.startGame(this.result ? this.result.mode : 'classic');
      } else if (this.resultsIndex === 1) {
        this.playSfx('ui_select', 0.82);
        const index = this.result && this.result.mode === 'endless' ? 1 : 0;
        this.game = null;
        this.gameState = null;
        this.result = null;
        this.toast = null;
        this.trail = null;
        this.openMode(index);
        this.syncAudio();
      } else {
        this.playSfx('ui_back', 0.72);
        this.goMenu(0);
      }
    }
  }

  finishGame(outcome) {
    const game = this.game;
    if (!game) return;
    this.stopMoveHold();
    const result = {
      outcome,
      mode: game.mode,
      difficulty: game.difficulty,
      score: game.score,
      lines: game.lines,
      level: game.level,
      timeMs: Math.round(game.elapsed),
      newRecord: false,
      best: null,
    };

    const saved = storage.recordResult(result.mode, result.difficulty, result);
    result.newRecord = saved.newRecord;
    result.best = saved.best;
    this.scores = storage.loadScores();

    this.result = result;
    this.gameState = 'results';
    this.resultsIndex = 0;
    this.toast = null;
    this.trail = null;
    this.now = Date.now();
    this.syncAudio();

    if (outcome === 'win') {
      this.playSfx('victory', 0.95);
    } else {
      this.playSfx('gameover', 0.9);
      if (result.newRecord) {
        const resultRef = result;
        const timer = setTimeout(() => {
          if (this.running && this.screen === 'game' && this.gameState === 'results' && this.result === resultRef) {
            this.playSfx('newrecord', 0.85);
          }
        }, 950);
        if (typeof timer.unref === 'function') timer.unref();
      }
    }
  }

  handleGameEvents(events) {
    if (!events || events.length === 0) return;
    for (const ev of events) {
      // После завершения партии оставшиеся события уже не нужны.
      if (this.gameState === 'results' || this.gameState === 'mp_wait') break;
      switch (ev.type) {
        case 'spawn':
          this.playSfx(`spawn_${ev.piece}`, 0.82);
          break;
        case 'move':
          this.playSfx('move', 0.42, 35);
          break;
        case 'rotate':
          this.playSfx('rotate', 0.56);
          break;
        case 'stepDown':
          this.playSfx('drop', ev.soft ? 0.5 : 0.34, 70);
          break;
        case 'hardDrop':
          if (ev.distance > 0) {
            this.trail = {
              cells: ev.trail,
              color: PIECE_COLORS[ev.piece],
              until: Date.now() + 130,
            };
            this.playSfx('harddrop', 0.86);
          }
          break;
        case 'lock':
          this.trail = null;
          this.playSfx('lock', 0.95);
          break;
        case 'clearStart':
          this.trail = null;
          this.playSfx(`line${Math.max(1, Math.min(4, ev.count))}`, 0.95);
          break;
        case 'clearEnd': {
          const name = LINE_NAMES[ev.count] || 'ЛИНИИ';
          const combo = ev.combo > 1 ? ` ×${ev.combo}` : '';
          this.showToast(`+${fmtInt(ev.gained)} ${name}${combo}`, ev.count === 4 ? P.gold : P.cyan);
          this.scoreFlashUntil = Date.now() + 220;
          break;
        }
        case 'levelUp':
          this.showToast(`УРОВЕНЬ ${ev.level}!`, P.gold);
          this.playSfx('levelup', 0.86);
          break;
        case 'win':
          if (this.mpMatch) {
            this.finishLocalMpRound('win');
            return;
          }
          this.finishGame('win');
          return;
        case 'gameOver':
          if (this.mpMatch) {
            this.finishLocalMpRound('over');
            return;
          }
          this.finishGame('over');
          return;
        default:
          break;
      }
    }
  }

  // ---------- мультиплеер: сеть и обнаружение ----------

  getMpOptions() {
    const opts = this.mpOptions || {};
    const discoveryPort = opts.udpPort !== undefined ? opts.udpPort : undefined;
    return {
      discoveryPort,
      broadcastTargets: opts.broadcastTargets || null,
      announceIntervalMs: opts.announceIntervalMs || 800,
      lobbyTtlMs: opts.lobbyTtlMs || MP_LOBBY_TTL_MS,
    };
  }

  getDefaultNickname() {
    return storage.normalizeNickname(this.settings.nickname);
  }

  showMpNotice(text, color = P.gold, ms = 2200) {
    this.mpNotice = { text, color, until: Date.now() + ms };
  }

  startMpDiscovery() {
    if (this.mpDiscovery) return;
    const opts = this.getMpOptions();
    const listener = new LanDiscoveryListener({ port: opts.discoveryPort });
    this.mpDiscovery = listener;
    listener.on('lobby', (info) => {
      if (this.mpDiscovery !== listener) return;
      this.upsertMpLobby(info);
    });
    listener.on('error', () => {
      if (this.mpDiscovery !== listener) return;
      this.showMpNotice('Ошибка сети при поиске лобби', P.red, 2500);
    });
    listener.start().catch(() => {
      if (this.mpDiscovery !== listener) return;
      this.mpDiscovery = null;
      try {
        listener.close();
      } catch (error) {
        // ignore
      }
      this.showMpNotice('Не удалось запустить поиск лобби в сети', P.red, 3500);
    });
  }

  stopMpDiscovery() {
    const listener = this.mpDiscovery;
    this.mpDiscovery = null;
    if (listener) {
      try {
        listener.removeAllListeners();
        listener.close();
      } catch (error) {
        // ignore
      }
    }
  }

  shutdownMp() {
    this.stopMpDiscovery();
    const host = this.mpHost;
    this.mpHost = null;
    if (host) {
      try {
        host.removeAllListeners();
        host.close();
      } catch (error) {
        // ignore
      }
    }
    const client = this.mpClient;
    this.mpClient = null;
    if (client) {
      try {
        client.removeAllListeners();
        client.destroy();
      } catch (error) {
        // ignore
      }
    }
  }

  upsertMpLobby(info) {
    if (!Array.isArray(this.mpLobbies)) this.mpLobbies = [];
    const index = this.mpLobbies.findIndex((item) => item.id === info.id);
    if (index >= 0) {
      this.mpLobbies[index] = info;
    } else {
      const sameHost = this.mpLobbies.findIndex((item) => item.address === info.address && item.port === info.port);
      if (sameHost >= 0) this.mpLobbies[sameHost] = info;
      else this.mpLobbies.push(info);
    }
  }

  pruneMpLobbies() {
    if (!Array.isArray(this.mpLobbies) || this.mpLobbies.length === 0) return;
    const ttl = this.getMpOptions().lobbyTtlMs;
    const now = Date.now();
    const fresh = this.mpLobbies.filter((lobby) => now - (lobby.lastSeen || 0) <= ttl);
    if (fresh.length !== this.mpLobbies.length) {
      this.mpLobbies = fresh;
      const total = 1 + fresh.length;
      if (this.mpSelected >= total) this.mpSelected = total - 1;
    }
  }

  // ---------- мультиплеер: экран хаба ----------

  openMpHub() {
    this.screen = 'mp_hub';
    this.mpSelected = 0;
    this.mpLobbies = [];
    this.mpNotice = null;
    this.mpAddresses = getLocalIPv4s();
    this.lastNavAt = 0;
    this.startMpDiscovery();
    this.terminal.invalidate(false);
  }

  returnToMpHub(text, color = P.gold) {
    this.stopMpDiscovery();
    this.screen = 'mp_hub';
    this.mpSelected = 0;
    this.mpLobbies = [];
    this.mpForm = null;
    this.mpJoin = null;
    this.mpMatch = null;
    this.mpLobby = null;
    this.mpChat = [];
    this.mpChatInput = null;
    this.mpChatScroll = 0;
    this.game = null;
    this.gameState = null;
    this.result = null;
    this.toast = null;
    this.trail = null;
    this.mpAddresses = getLocalIPv4s();
    this.lastNavAt = 0;
    this.mpNotice = text ? { text, color, until: Date.now() + 3000 } : null;
    this.startMpDiscovery();
    this.syncAudio();
    this.terminal.invalidate(false);
  }

  onMpHubKey(name, ch) {
    const lobbies = Array.isArray(this.mpLobbies) ? this.mpLobbies : [];
    const total = 1 + lobbies.length;
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.mpSelected = ((Number(this.mpSelected) || 0) + delta + total) % total;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.7);
      this.stopMpDiscovery();
      this.goMenu(MENU_MP);
      return;
    }
    if (name === 'char' && App.isChar(ch, 'r', 'к')) {
      this.playSfx('ui_move', 0.65);
      this.mpLobbies = [];
      this.mpSelected = 0;
      this.showMpNotice('Обновляем список лобби…', P.cyan, 1200);
      return;
    }
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      const selected = Math.max(0, Math.min(total - 1, Number(this.mpSelected) || 0));
      if (selected === 0) {
        this.playSfx('ui_select', 0.82);
        this.openMpCreate();
        return;
      }
      const lobby = lobbies[selected - 1];
      if (!lobby) return;
      if (lobby.players >= lobby.maxPlayers) {
        this.playSfx('ui_back', 0.7);
        this.showMpNotice('Лобби заполнено', P.red);
        return;
      }
      this.playSfx('ui_select', 0.82);
      this.beginMpJoin(lobby);
    }
  }

  // ---------- мультиплеер: создание лобби ----------

  openMpCreate() {
    const nick = this.getDefaultNickname();
    const diffIndex = Math.max(0, DIFFICULTY_ORDER.indexOf(this.settings.difficulty));
    this.mpForm = {
      lobbyName: `Лобби ${nick}`.slice(0, MP_LOBBY_NAME_MAX),
      modeIndex: 0,
      difficultyIndex: diffIndex,
      maxPlayers: 2,
      password: '',
      field: 0,
      error: '',
      creating: false,
    };
    this.screen = 'mp_create';
    this.lastNavAt = 0;
    this.terminal.invalidate(false);
  }

  onMpCreateKey(name, ch) {
    const form = this.mpForm;
    if (!form) return;
    if (form.creating) return;

    if (name === 'escape') {
      this.playSfx('ui_back', 0.7);
      this.mpForm = null;
      this.screen = 'mp_hub';
      this.lastNavAt = 0;
      this.terminal.invalidate(false);
      return;
    }
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      form.field = ((Number(form.field) || 0) + delta + MP_CREATE_FIELDS) % MP_CREATE_FIELDS;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    if (name === 'left' || name === 'right') {
      if (!this.navAllowed()) return;
      const delta = name === 'left' ? -1 : 1;
      if (form.field === 1) {
        form.modeIndex = (form.modeIndex + delta + 2) % 2;
        this.playSfx('ui_move', 0.65);
      } else if (form.field === 2) {
        form.difficultyIndex = ((Number(form.difficultyIndex) || 0) + delta + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length;
        this.playSfx('ui_move', 0.65);
      } else if (form.field === 3) {
        form.maxPlayers = ((form.maxPlayers - 2 + delta + 7) % 7) + 2;
        this.playSfx('ui_move', 0.65);
      }
      return;
    }
    if (name === 'backspace') {
      if (form.field === 0 || form.field === 4) {
        const key = form.field === 0 ? 'lobbyName' : 'password';
        const chars = Array.from(form[key] || '');
        if (chars.length > 0) {
          chars.pop();
          form[key] = chars.join('');
          this.playSfx('ui_move', 0.4, 30);
        }
      }
      return;
    }
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      if (form.field === MP_CREATE_FIELDS - 1) {
        this.submitMpCreate();
      } else {
        form.field = Math.min(MP_CREATE_FIELDS - 1, form.field + 1);
        this.playSfx('ui_move', 0.65);
      }
      return;
    }
    // Ввод текста в поля названия и пароля.
    const isText = form.field === 0 || form.field === 4;
    if (!isText) return;
    let char = '';
    if (name === 'char') char = ch || '';
    else if (name === 'space' && form.field === 0) char = ' ';
    else return;
    if (!char || char.length === 0) return;
    const cp = char.codePointAt(0);
    if (cp < 0x20 || cp === 0x7f) return;
    if (form.field === 4 && cp === 0x20) return;
    const key = form.field === 0 ? 'lobbyName' : 'password';
    const max = form.field === 0 ? MP_LOBBY_NAME_MAX : MP_PASSWORD_MAX;
    const chars = Array.from(form[key] || '');
    if (chars.length >= max) return;
    chars.push(char);
    form[key] = chars.join('');
    form.error = '';
    this.playSfx('ui_move', 0.35, 35);
  }

  submitMpCreate() {
    const form = this.mpForm;
    if (!form || form.creating) return;
    const hostName = this.getDefaultNickname();
    const lobbyName = sanitizeText(form.lobbyName, MAX_LOBBY_NAME_LEN, `Лобби ${hostName}`);
    const mode = form.modeIndex === 1 ? 'endless' : 'classic';
    const difficulty = DIFFICULTY_ORDER[form.difficultyIndex] || this.settings.difficulty;
    const maxPlayers = Math.max(2, Math.min(8, Number(form.maxPlayers) || 2));
    const password = Array.from(form.password || '').slice(0, MP_PASSWORD_MAX).join('');

    form.creating = true;
    form.error = '';
    const opts = this.getMpOptions();
    const host = new LobbyHost({
      name: lobbyName,
      hostName,
      mode,
      maxPlayers,
      password,
      difficulty,
      discoveryPort: opts.discoveryPort,
      broadcastTargets: opts.broadcastTargets,
      announceIntervalMs: opts.announceIntervalMs,
    });
    this.attachHostEvents(host);
    this.mpHost = host;

    host
      .start()
      .then(({ port }) => {
        if (this.mpHost !== host) {
          try {
            host.removeAllListeners();
            host.close();
          } catch (error) {
            // ignore
          }
          return;
        }
        this.stopMpDiscovery();
        this.mpForm = null;
        const info = host.getLobbyInfo();
        this.mpLobby = {
          id: info.id,
          name: info.name,
          hostName: info.hostName,
          mode: info.mode,
          difficulty: info.difficulty,
          maxPlayers: info.maxPlayers,
          hasPassword: info.hasPassword,
          port,
          address: '',
          players: host.getPlayers(),
          youId: 'host',
          isHost: true,
        };
        this.mpMatch = null;
        this.mpNotice = null;
        this.mpLobbyCursor = 0;
        this.mpChat = [];
        this.mpChatInput = null;
        this.mpChatScroll = 0;
        this.screen = 'mp_lobby';
        this.pauseIndex = 0;
        this.resultsIndex = 0;
        this.lastNavAt = 0;
        this.playSfx('ui_select', 0.85);
        this.terminal.invalidate(false);
      })
      .catch(() => {
        if (this.mpHost === host) this.mpHost = null;
        try {
          host.removeAllListeners();
          host.close();
        } catch (error) {
          // ignore
        }
        if (this.mpForm === form) {
          form.creating = false;
          form.error = 'Не удалось открыть лобби в сети';
        }
      });
  }

  attachHostEvents(host) {
    host.on('lobby', (msg) => {
      if (this.mpHost !== host) return;
      if (this.mpLobby) {
        this.mpLobby.players = msg.players;
        if (msg.lobby) {
          this.mpLobby.name = msg.lobby.name || this.mpLobby.name;
          this.mpLobby.hostName = msg.lobby.hostName || this.mpLobby.hostName;
          this.mpLobby.mode = msg.lobby.mode || this.mpLobby.mode;
          this.mpLobby.difficulty = msg.lobby.difficulty || this.mpLobby.difficulty;
          this.mpLobby.maxPlayers = msg.lobby.maxPlayers || this.mpLobby.maxPlayers;
          this.mpLobby.hasPassword = Boolean(msg.lobby.hasPassword);
        }
      }
    });
    host.on('game_start', (msg) => {
      if (this.mpHost !== host) return;
      this.startMpMatch(msg);
    });
    host.on('states', (msg) => {
      if (this.mpHost !== host) return;
      this.updateMpStates(msg);
    });
    host.on('game_over', (msg) => {
      if (this.mpHost !== host) return;
      this.applyMpGameOver(msg);
    });
    host.on('host_error', (message) => {
      if (this.mpHost !== host) return;
      this.showMpNotice(message, P.red, 1800);
    });
    host.on('chat', (message) => {
      if (this.mpHost !== host) return;
      this.pushMpChat(message);
    });
  }

  // ---------- мультиплеер: подключение к лобби ----------

  beginMpJoin(lobby) {
    this.mpJoin = {
      lobby: { ...lobby },
      password: '',
      error: '',
      connecting: false,
    };
    this.screen = 'mp_password';
    this.lastNavAt = 0;
    this.terminal.invalidate(false);
    if (!lobby.hasPassword) this.connectMpLobby();
  }

  connectMpLobby() {
    const join = this.mpJoin;
    if (!join || join.connecting) return;
    join.connecting = true;
    join.error = '';
    if (this.mpClient) {
      const old = this.mpClient;
      this.mpClient = null;
      old.removeAllListeners();
      old.destroy();
    }
    const client = new LobbyClient();
    this.mpClient = client;
    this.attachClientEvents(client);
    client.connect({
      address: join.lobby.address,
      port: join.lobby.port,
      name: this.getDefaultNickname(),
      password: join.lobby.hasPassword && join.password ? join.password : null,
    });
  }

  attachClientEvents(client) {
    client.on('auth_required', () => {
      if (this.mpClient !== client) return;
      const join = this.mpJoin;
      if (join) {
        join.lobby.hasPassword = true;
        join.connecting = false;
      }
    });
    client.on('auth_failed', (e) => {
      if (this.mpClient !== client) return;
      const join = this.mpJoin;
      if (join) {
        join.connecting = false;
        join.error = (e && e.message) || 'Неверный пароль';
        join.password = '';
      }
      this.playSfx('ui_back', 0.7);
    });
    client.on('error', (e) => {
      if (this.mpClient !== client) return;
      this.mpClient = null;
      const join = this.mpJoin;
      if (this.screen === 'mp_password' && join) {
        join.connecting = false;
        join.error = (e && e.message) || 'Не удалось подключиться';
      } else {
        this.showMpNotice((e && e.message) || 'Ошибка сети', P.red, 2500);
      }
    });
    client.on('joined', (msg) => {
      if (this.mpClient !== client) return;
      this.onMpJoined(msg);
    });
    client.on('lobby', (msg) => {
      if (this.mpClient !== client) return;
      if (this.mpLobby) {
        if (Array.isArray(msg.players)) this.mpLobby.players = msg.players;
        if (msg.lobby) {
          this.mpLobby.name = msg.lobby.name || this.mpLobby.name;
          this.mpLobby.hostName = msg.lobby.hostName || this.mpLobby.hostName;
          this.mpLobby.maxPlayers = msg.lobby.maxPlayers || this.mpLobby.maxPlayers;
          this.mpLobby.mode = msg.lobby.mode || this.mpLobby.mode;
          this.mpLobby.difficulty = msg.lobby.difficulty || this.mpLobby.difficulty;
          this.mpLobby.hasPassword = Boolean(msg.lobby.hasPassword);
        }
      }
    });
    client.on('game_start', (msg) => {
      if (this.mpClient !== client) return;
      this.startMpMatch(msg);
    });
    client.on('states', (msg) => {
      if (this.mpClient !== client) return;
      this.updateMpStates(msg);
    });
    client.on('game_over', (msg) => {
      if (this.mpClient !== client) return;
      this.applyMpGameOver(msg);
    });
    client.on('chat', (message) => {
      if (this.mpClient !== client) return;
      this.pushMpChat(message);
    });
    client.on('match_aborted', () => {
      if (this.mpClient !== client) return;
      if (!this.mpMatch) return;
      this.game = null;
      this.mpMatch = null;
      this.gameState = null;
      this.result = null;
      this.toast = null;
      this.trail = null;
      this.mpChatInput = null;
      this.mpChatScroll = 0;
      this.screen = 'mp_lobby';
      this.pauseIndex = 0;
      this.resultsIndex = 0;
      this.lastNavAt = 0;
      this.showMpNotice('Хост завершил матч', P.gold, 2200);
      this.playSfx('ui_back', 0.72);
      this.syncAudio();
      this.terminal.invalidate(false);
    });
    client.on('closed', (info) => {
      if (this.mpClient !== client) return;
      this.mpClient = null;
      this.onMpClientClosed(info);
    });
  }

  onMpClientClosed(info) {
    const reason = info && info.reason;
    if (this.screen === 'mp_password') {
      const join = this.mpJoin;
      if (join) {
        join.connecting = false;
        if (!join.error) join.error = reason === 'lobby_closed' ? 'Хост закрыл лобби' : 'Соединение прервано';
      }
      return;
    }
    const text = reason === 'lobby_closed'
      ? 'Хост закрыл лобби'
      : reason === 'timeout'
        ? 'Связь с хостом потеряна'
        : 'Соединение с хостом потеряно';
    this.returnToMpHub(text, P.red);
  }

  onMpJoined(msg) {
    this.stopMpDiscovery();
    const join = this.mpJoin;
    const lobby = msg.lobby || {};
    this.mpLobby = {
      id: lobby.id,
      name: lobby.name || 'Лобби',
      hostName: lobby.hostName || 'Хост',
      mode: lobby.mode === 'endless' ? 'endless' : 'classic',
      difficulty: DIFFICULTIES[lobby.difficulty] ? lobby.difficulty : 'normal',
      maxPlayers: lobby.maxPlayers || 2,
      hasPassword: Boolean(lobby.hasPassword),
      port: lobby.port || (join && join.lobby.port),
      address: join && join.lobby.address,
      players: Array.isArray(msg.players) ? msg.players : [],
      youId: msg.you ? msg.you.id : null,
      isHost: false,
    };
    this.mpJoin = null;
    this.mpForm = null;
    this.mpMatch = null;
    this.mpLobbyCursor = 0;
    this.mpChat = [];
    this.mpChatInput = null;
    this.mpChatScroll = 0;
    if (Array.isArray(msg.chat)) {
      for (const entry of msg.chat) this.pushMpChat(entry);
    }
    this.screen = 'mp_lobby';
    this.pauseIndex = 0;
    this.resultsIndex = 0;
    this.lastNavAt = 0;
    this.playSfx('ui_select', 0.85);
    this.terminal.invalidate(false);
  }

  onMpPasswordKey(name, ch) {
    const join = this.mpJoin;
    if (!join) {
      this.returnToMpHub();
      return;
    }
    const cancelToHub = () => {
      this.playSfx('ui_back', 0.7);
      if (this.mpClient) {
        const client = this.mpClient;
        this.mpClient = null;
        client.removeAllListeners();
        client.destroy();
      }
      this.mpJoin = null;
      this.mpNotice = null;
      this.screen = 'mp_hub';
      this.lastNavAt = 0;
      this.terminal.invalidate(false);
    };

    if (name === 'escape') {
      cancelToHub();
      return;
    }
    if (join.connecting) return;

    const hasPassword = Boolean(join.lobby.hasPassword);
    if (hasPassword) {
      if (name === 'backspace') {
        const chars = Array.from(join.password || '');
        if (chars.length > 0) {
          chars.pop();
          join.password = chars.join('');
          join.error = '';
          this.playSfx('ui_move', 0.4, 30);
        }
        return;
      }
      if (App.isConfirm(name)) {
        if (!this.confirmAllowed()) return;
        // Если соединение ещё живо (после неверного пароля) — отправляем пароль повторно.
        if (this.mpClient && this.mpClient.status === 'auth_pending' && this.mpClient.submitPassword(join.password)) {
          join.connecting = true;
          join.error = '';
          this.playSfx('ui_select', 0.75);
        } else {
          this.playSfx('ui_select', 0.75);
          this.connectMpLobby();
        }
        return;
      }
      let char = '';
      if (name === 'char') char = ch || '';
      else if (name === 'space') char = ' ';
      else return;
      if (!char) return;
      const cp = char.codePointAt(0);
      if (cp < 0x21 || cp === 0x7f) return;
      const chars = Array.from(join.password || '');
      if (chars.length >= MAX_PASSWORD_LEN) return;
      chars.push(char);
      join.password = chars.join('');
      join.error = '';
      this.playSfx('ui_move', 0.35, 35);
      return;
    }

    // Лобби без пароля: после ошибки можно повторить попытку.
    if (App.isConfirm(name)) {
      if (!this.confirmAllowed()) return;
      join.error = '';
      this.playSfx('ui_select', 0.75);
      this.connectMpLobby();
    }
  }

  // ---------- мультиплеер: лобби ----------

  onMpLobbyKey(name, ch) {
    const lobby = this.mpLobby;
    if (!lobby) return;
    if (this.mpChatInput !== null) {
      this.onMpLobbyChatKey(name, ch);
      return;
    }
    // T (латиница/кириллица) или «/» — начать ввод сообщения в чат лобби.
    if (name === 'char' && App.isChar(ch, 't', 'е', '/')) {
      this.mpChatInput = '';
      this.mpChatScroll = 0;
      this.playSfx('ui_select', 0.72);
      return;
    }
    // Прокрутка истории чата: PageUp / [ — к старым, PageDown / ] — к новым.
    if (name === 'pageup' || (name === 'char' && App.isChar(ch, '[', 'х'))) {
      this.scrollMpChat(1);
      return;
    }
    if (name === 'pagedown' || (name === 'char' && App.isChar(ch, ']', 'ъ'))) {
      this.scrollMpChat(-1);
      return;
    }
    if (name === 'home') {
      this.scrollMpChat(Infinity);
      return;
    }
    if (name === 'end') {
      this.scrollMpChat(-Infinity);
      return;
    }
    const players = Array.isArray(lobby.players) ? lobby.players : [];

    if (lobby.isHost) {
      if (name === 'escape' || name === 'backspace') {
        this.playSfx('ui_back', 0.72);
        this.exitMpLobbyToHub('Лобби закрыто', P.muted);
        return;
      }
      if (name === 'up' || name === 'down') {
        if (!this.navAllowed()) return;
        const delta = name === 'up' ? -1 : 1;
        this.mpLobbyCursor = ((Number(this.mpLobbyCursor) || 0) + delta + 2) % 2;
        this.playSfx('ui_move', 0.6, 30);
        return;
      }
      if (name === 'left' || name === 'right') {
        if (!this.navAllowed()) return;
        if (!this.mpHost) return;
        const delta = name === 'left' ? -1 : 1;
        if (this.mpLobbyCursor === 0) {
          const nextMode = lobby.mode === 'classic' ? 'endless' : 'classic';
          this.mpHost.setMode(nextMode);
          this.playSfx('ui_move', 0.68);
        } else {
          const idx = Math.max(0, DIFFICULTY_ORDER.indexOf(lobby.difficulty || 'normal'));
          const next = DIFFICULTY_ORDER[(idx + delta + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length];
          this.mpHost.setDifficulty(next);
          this.playSfx('ui_move', 0.68);
        }
        return;
      }
      if (name === 'enter') {
        if (!this.confirmAllowed()) return;
        if (!this.mpHost) return;
        if (players.length < 2) {
          this.playSfx('ui_back', 0.7);
          this.showMpNotice('Нужно хотя бы 2 игрока', P.red, 1800);
          return;
        }
        if (players.some((p) => !p.isHost && !p.ready)) {
          this.playSfx('ui_back', 0.7);
          this.showMpNotice('Не все игроки готовы', P.red, 1800);
          return;
        }
        this.playSfx('ui_select', 0.85);
        this.mpHost.startGame();
      }
      return;
    }

    // Гость: Enter или пробел переключают готовность, Esc — выход из лобби.
    if (name === 'escape' || name === 'backspace') {
      this.playSfx('ui_back', 0.72);
      this.exitMpLobbyToHub('Вы покинули лобби', P.muted);
      return;
    }
    if (name === 'enter' || name === 'space') {
      if (!this.confirmAllowed()) return;
      const self = players.find((p) => p.id === lobby.youId);
      if (!self || !this.mpClient) return;
      const next = !self.ready;
      self.ready = next;
      if (Array.isArray(this.mpClient.players)) {
        const cself = this.mpClient.players.find((p) => p.id === lobby.youId);
        if (cself) cself.ready = next;
      }
      this.mpClient.setReady(next);
      if (next) this.playSfx('ui_select', 0.82);
      else this.playSfx('ui_back', 0.68);
    }
  }

  onMpLobbyChatKey(name, ch) {
    if (name === 'escape') {
      this.mpChatInput = null;
      this.playSfx('ui_back', 0.7);
      return;
    }
    if (name === 'enter') {
      const text = String(this.mpChatInput || '').trim();
      this.playSfx('ui_select', 0.75);
      if (text) this.sendMpChatMessage(text);
      this.mpChatInput = null;
      this.mpChatScroll = 0;
      return;
    }
    if (name === 'backspace') {
      const chars = Array.from(this.mpChatInput || '');
      if (chars.length > 0) {
        chars.pop();
        this.mpChatInput = chars.join('');
        this.playSfx('ui_move', 0.4, 30);
      }
      return;
    }
    let char = '';
    if (name === 'char') char = ch || '';
    else if (name === 'space') char = ' ';
    else return;
    if (!char) return;
    const cp = char.codePointAt(0);
    if (cp < 0x20 || cp === 0x7f) return;
    const chars = Array.from(this.mpChatInput || '');
    if (chars.length >= MAX_CHAT_LEN) return;
    chars.push(char);
    this.mpChatInput = chars.join('');
    this.playSfx('ui_move', 0.3, 35);
  }

  sendMpChatMessage(text) {
    const clean = sanitizeChatText(text);
    if (!clean) return false;
    if (this.mpHost) return Boolean(this.mpHost.sendChat(clean));
    if (this.mpClient) return Boolean(this.mpClient.sendChat(clean));
    return false;
  }

  scrollMpChat(delta) {
    const total = Array.isArray(this.mpChat) ? this.mpChat.length : 0;
    const maxScroll = Math.max(0, total - 3);
    const current = Math.max(0, Math.min(maxScroll, Number(this.mpChatScroll) || 0));
    let next;
    if (delta === Infinity) next = maxScroll;
    else if (delta === -Infinity) next = 0;
    else next = Math.max(0, Math.min(maxScroll, current + delta));
    if (next === current) return;
    this.mpChatScroll = next;
    this.playSfx('ui_move', 0.5, 30);
  }

  pushMpChat(message) {
    if (!message || typeof message !== 'object') return;
    const text = sanitizeChatText(message.text);
    if (!text) return;
    const id = String(message.id || `${message.from || ''}:${message.ts || ''}:${text}`);
    if (!Array.isArray(this.mpChat)) this.mpChat = [];
    if (this.mpChat.some((m) => m.id === id)) return;
    const entry = {
      id,
      from: String(message.from || ''),
      name: sanitizeText(message.name, MAX_NAME_LEN, 'Игрок'),
      text,
      ts: Number(message.ts) || Date.now(),
    };
    if (Number.isInteger(message.color)) entry.color = message.color;
    this.mpChat.push(entry);
    if (this.mpChat.length > 50) this.mpChat.splice(0, this.mpChat.length - 50);
    // Если игрок читает историю, новые сообщения не должны сдвигать выбранный фрагмент.
    if (this.mpChatScroll > 0) this.mpChatScroll += 1;
  }

  exitMpLobbyToHub(noticeText, color = P.gold) {
    if (this.mpHost) {
      const host = this.mpHost;
      this.mpHost = null;
      host.removeAllListeners();
      try {
        host.close();
      } catch (error) {
        // ignore
      }
    }
    if (this.mpClient) {
      const client = this.mpClient;
      this.mpClient = null;
      client.removeAllListeners();
      try {
        client.leave();
      } catch (error) {
        // ignore
      }
    }
    this.mpLobby = null;
    this.mpMatch = null;
    this.game = null;
    this.gameState = null;
    this.result = null;
    this.trail = null;
    this.toast = null;
    this.mpLobbyCursor = 0;
    this.mpMenuIndex = 0;
    this.returnToMpHub(noticeText, color);
  }

  // ---------- мультиплеер: матч ----------

  startMpMatch(msg) {
    this.stopMoveHold();
    this.mpChatInput = null;
    this.mpChatScroll = 0;
    const youId = this.mpHost ? 'host' : this.mpLobby ? this.mpLobby.youId : null;
    let youName = 'Вы';
    if (this.mpHost) youName = this.mpHost.hostName;
    else if (this.mpLobby && Array.isArray(this.mpLobby.players)) {
      const self = this.mpLobby.players.find((p) => p.id === youId);
      if (self) youName = self.name;
    }
    const players = (Array.isArray(msg.players) ? msg.players : []).map((p) => ({
      id: p.id,
      name: p.name,
      isHost: Boolean(p.isHost),
    }));
    const difficulty = DIFFICULTIES[msg.difficulty] ? msg.difficulty : 'normal';
    const mode = msg.mode === 'endless' ? 'endless' : 'classic';
    const seed = Number.isFinite(Number(msg.seed)) ? Number(msg.seed) >>> 0 : 0;

    this.mpMatch = {
      gameId: msg.gameId,
      mode,
      difficulty,
      seed,
      youId,
      youName,
      players,
      states: players.map((p) => ({
        id: p.id,
        name: p.name,
        score: 0,
        lines: 0,
        level: 1,
        finished: false,
        outcome: null,
      })),
      localFinished: false,
      localOutcome: null,
      lastSent: '',
      gameOver: null,
      winnerId: null,
      reason: null,
    };

    // Одинаковый сид у всех участников — одинаковая последовательность фигур (7-bag).
    this.game = new Game({ mode, difficulty, rng: makeRng(seed) });
    this.screen = 'game';
    this.gameState = 'countdown';
    this.result = null;
    this.toast = null;
    this.trail = null;
    this.pauseIndex = 0;
    this.mpMenuIndex = 0;
    this.resultsIndex = 0;
    this.startFlashUntil = 0;
    this.scoreFlashUntil = 0;
    this.countdownRemaining = Number(msg.countdownMs) > 0 ? Number(msg.countdownMs) : COUNTDOWN_STEP_MS * 3;
    this.lastCountdownDigit = 3;
    this.spaceLastAt = 0;
    this.spaceRepeatActive = false;
    this.spaceHadFirst = false;
    this.now = Date.now();
    this.lastTickAt = this.now;
    this.syncAudio();
    this.playSfx('countdown', 0.72);
    this.terminal.invalidate(false);
    this.render();
  }

  syncMpState(force = false) {
    const match = this.mpMatch;
    const game = this.game;
    if (!match || !game) return;
    if (!force && this.gameState !== 'playing' && this.gameState !== 'mp_wait' && this.gameState !== 'match_menu') return;
    const finished = game.phase === 'won' || game.phase === 'over' || match.localFinished;
    const outcome = match.localOutcome || (game.phase === 'won' ? 'win' : game.phase === 'over' ? 'over' : null);
    const state = {
      score: Math.max(0, Math.floor(Number(game.score) || 0)),
      lines: Math.max(0, Math.floor(Number(game.lines) || 0)),
      level: Math.max(1, Math.floor(Number(game.level) || 1)),
      finished: Boolean(finished),
      outcome,
    };
    const key = `${state.score}|${state.lines}|${state.level}|${state.finished ? 1 : 0}|${state.outcome || ''}`;
    if (!force && key === match.lastSent) return;
    match.lastSent = key;
    if (this.mpHost) this.mpHost.updateOwnState(state);
    else if (this.mpClient) this.mpClient.sendState(state);
  }

  finishLocalMpRound(outcome) {
    const match = this.mpMatch;
    if (!match || match.localFinished) return;
    this.stopMoveHold();
    match.localFinished = true;
    match.localOutcome = outcome === 'win' ? 'win' : 'over';
    this.gameState = 'mp_wait';
    this.trail = null;
    this.toast = null;
    this.now = Date.now();
    if (outcome === 'win') this.playSfx('victory', 0.95);
    else this.playSfx('gameover', 0.9);
    this.syncAudio();
    this.syncMpState(true);
  }

  updateMpStates(msg) {
    const match = this.mpMatch;
    if (!match || !msg) return;
    if (msg.gameId !== undefined && msg.gameId !== match.gameId) return;
    if (!Array.isArray(msg.players)) return;
    match.states = msg.players.map((p) => ({
      id: p.id,
      name: p.name || 'Игрок',
      score: Math.max(0, Math.floor(Number(p.score) || 0)),
      lines: Math.max(0, Math.floor(Number(p.lines) || 0)),
      level: Math.max(1, Math.floor(Number(p.level) || 1)),
      finished: Boolean(p.finished),
      outcome: p.outcome || null,
    }));
  }

  applyMpGameOver(msg) {
    const match = this.mpMatch;
    if (!match || !msg) return;
    if (msg.gameId !== undefined && msg.gameId !== match.gameId) return;
    const wasWaiting = this.gameState === 'mp_wait';
    match.gameOver = msg;
    match.winnerId = msg.winnerId;
    match.reason = msg.reason;
    match.states = (Array.isArray(msg.players) ? msg.players : []).map((p) => ({
      id: p.id,
      name: p.name || 'Игрок',
      score: Math.max(0, Math.floor(Number(p.score) || 0)),
      lines: Math.max(0, Math.floor(Number(p.lines) || 0)),
      level: Math.max(1, Math.floor(Number(p.level) || 1)),
      finished: Boolean(p.finished),
      outcome: p.outcome || null,
    }));
    if (this.mpLobby && Array.isArray(msg.players)) {
      const prevPlayers = Array.isArray(this.mpLobby.players) ? this.mpLobby.players : [];
      this.mpLobby.players = msg.players.map((p) => {
        const prev = prevPlayers.find((x) => x.id === p.id);
        const entry = { id: p.id, name: p.name, isHost: p.id === 'host', ready: p.id === 'host' };
        if (prev && Number.isInteger(prev.color)) entry.color = prev.color;
        return entry;
      });
    }
    this.gameState = 'results';
    this.resultsIndex = 0;
    this.trail = null;
    this.toast = null;
    this.now = Date.now();
    const iWon = msg.winnerId === match.youId;
    const alreadyPlayed = wasWaiting && ((iWon && match.localOutcome === 'win') || (!iWon && match.localOutcome === 'over'));
    if (!alreadyPlayed) {
      if (iWon) this.playSfx('victory', 0.95);
      else this.playSfx('gameover', 0.9);
    }
    this.syncAudio();
  }

  // ---------- мультиплеер: меню выхода из матча (без паузы) ----------

  openMpMenu() {
    if (!this.mpMatch) return;
    if (this.gameState !== 'playing' && this.gameState !== 'mp_wait' && this.gameState !== 'match_menu') return;
    this.stopMoveHold();
    if (this.gameState !== 'match_menu') this.mpMenuReturnState = this.gameState;
    this.gameState = 'match_menu';
    this.mpMenuIndex = 0;
    this.playSfx('ui_select', 0.72);
  }

  closeMpMenu() {
    if (this.gameState !== 'match_menu') return;
    this.gameState = this.mpMenuReturnState === 'mp_wait' ? 'mp_wait' : 'playing';
    this.lastTickAt = Date.now();
    this.now = this.lastTickAt;
    this.playSfx('ui_back', 0.68);
  }

  onMpMenuKey(name, ch) {
    if (name === 'escape' || App.isChar(ch, 'p', 'з')) {
      this.closeMpMenu();
      return;
    }
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.mpMenuIndex = ((Number(this.mpMenuIndex) || 0) + delta + 3) % 3;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    if (name === 'enter') {
      if (!this.confirmAllowed()) return;
      const choice = Number(this.mpMenuIndex) || 0;
      if (choice === 0) {
        this.closeMpMenu();
      } else if (choice === 1) {
        this.playSfx('ui_back', 0.72);
        this.leaveMpMatchToLobby();
      } else {
        this.leaveMpToMenu();
      }
    }
  }

  /** Выйти из текущего матча в лобби: хост завершает матч для всех, гость остаётся в лобби. */
  leaveMpMatchToLobby() {
    if (this.mpHost) {
      this.mpHost.abortMatch();
      this.returnToMpLobby('Матч завершён — вы в лобби');
      return;
    }
    if (this.mpClient) {
      this.mpClient.leaveMatch();
      if (this.mpLobby && Array.isArray(this.mpLobby.players)) {
        const self = this.mpLobby.players.find((p) => p.id === this.mpLobby.youId);
        if (self) self.ready = false;
      }
      if (this.mpClient && Array.isArray(this.mpClient.players)) {
        const self = this.mpClient.players.find((p) => p.id === this.mpLobby.youId);
        if (self) self.ready = false;
      }
      this.returnToMpLobby('Вы вышли из матча в лобби');
    }
  }

  onMpResultsKey(name, ch) {
    void ch;
    if (name === 'up' || name === 'down') {
      if (!this.navAllowed()) return;
      const delta = name === 'up' ? -1 : 1;
      this.resultsIndex = ((Number(this.resultsIndex) || 0) + delta + 2) % 2;
      this.playSfx('ui_move', 0.6, 30);
      return;
    }
    if (name === 'enter') {
      if (!this.confirmAllowed()) return;
      if (this.resultsIndex === 0) {
        this.returnToMpLobby();
      } else {
        this.leaveMpToMenu();
      }
      return;
    }
    if (name === 'escape' || name === 'backspace') {
      this.leaveMpToMenu();
    }
  }

  returnToMpLobby(noticeText = null) {
    this.game = null;
    this.gameState = null;
    this.result = null;
    this.trail = null;
    this.toast = null;
    this.mpMatch = null;
    this.screen = 'mp_lobby';
    this.pauseIndex = 0;
    this.mpMenuIndex = 0;
    this.mpLobbyCursor = 0;
    this.mpChatInput = null;
    this.mpChatScroll = 0;
    this.resultsIndex = 0;
    this.lastNavAt = 0;
    if (this.mpLobby) {
      if (this.mpHost) {
        const players = this.mpHost.getPlayers();
        if (Array.isArray(players) && players.length > 0) this.mpLobby.players = players;
      } else if (!Array.isArray(this.mpLobby.players)) {
        this.mpLobby.players = [];
      }
    }
    this.mpNotice = noticeText ? { text: noticeText, color: P.gold, until: Date.now() + 2200 } : null;
    this.playSfx('ui_select', 0.82);
    this.syncAudio();
    this.terminal.invalidate(false);
  }

  leaveMpToMenu() {
    this.playSfx('ui_back', 0.72);
    if (this.mpHost) {
      const host = this.mpHost;
      this.mpHost = null;
      host.removeAllListeners();
      try {
        host.close();
      } catch (error) {
        // ignore
      }
    }
    if (this.mpClient) {
      const client = this.mpClient;
      this.mpClient = null;
      client.removeAllListeners();
      try {
        client.leave();
      } catch (error) {
        // ignore
      }
    }
    this.stopMpDiscovery();
    this.mpLobby = null;
    this.mpMatch = null;
    this.mpJoin = null;
    this.mpForm = null;
    this.goMenu(MENU_MP);
  }
}

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(`TetrUI ${APP_VERSION}\n`);
    return;
  }
  if (args.includes('--self-test')) {
    const result = runtime.runSelfTest();
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    process.stdout.write(result.ok ? 'SELF-TEST OK\n' : 'SELF-TEST FAILED\n');
    process.exit(result.ok ? 0 : 1);
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    process.stderr.write('TetrUI запускается только в интерактивном терминале.\nЗапустите TetrUI.exe двойным кликом или Tetris.bat из исходников.\n');
    process.exit(1);
  }

  const keyState = new KeyState(runtime.getResources());
  const app = new App({ keyState });
  let failed = false;

  const fatal = (error) => {
    if (failed) return;
    failed = true;
    try {
      app.cleanup();
      app.terminal.leave();
    } catch (inner) {
      // ignore
    }
    if (error) {
      try {
        process.stderr.write(`\nОшибка TetrUI: ${error && error.stack ? error.stack : error}\n`);
      } catch (inner) {
        // ignore
      }
    }
    process.exit(1);
  };

  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  process.on('SIGINT', () => app.quit(0));
  process.on('SIGTERM', () => app.quit(0));
  process.on('SIGHUP', () => app.quit(0));

  try {
    app.start();
  } catch (error) {
    fatal(error);
  }
}

if (require.main === module) main();

module.exports = { App, KeyDecoder };
