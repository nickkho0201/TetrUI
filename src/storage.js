'use strict';

const fs = require('fs');
const path = require('path');
const { DIFFICULTY_ORDER, MODES, DIFFICULTIES } = require('./tetris');
const runtime = require('./runtime');

const ROOT_DIR = runtime.getRootDir();
// Переменная TETRIS_DATA_DIR позволяет увести настройки и рекорды в отдельную папку (используется тестами).
// В упакованном exe данные лежат в %LOCALAPPDATA%\TetrUI\data, в исходниках — в <проект>\data.
const DATA_DIR = runtime.getDataDir();
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SCORES_FILE = path.join(DATA_DIR, 'scores.json');

const NICKNAME_MAX_LEN = 16;
const DEFAULT_NICKNAME = 'Игрок';
const REPEAT_DELAY_MIN = 0;
const REPEAT_DELAY_MAX = 1000;
const REPEAT_DELAY_STEP = 10;
const DEFAULT_REPEAT_DELAY = 170;

const DEFAULT_SETTINGS = Object.freeze({
  music: true,
  sfx: true,
  volume: 70,
  ghost: true,
  grid: true,
  repeatDelay: DEFAULT_REPEAT_DELAY,
  difficulty: 'normal',
  nickname: DEFAULT_NICKNAME,
});

function normalizeNickname(value) {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(cleaned).slice(0, NICKNAME_MAX_LEN).join('').trim();
  return chars || DEFAULT_NICKNAME;
}

function clampVolume(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.volume;
  return Math.max(0, Math.min(100, Math.round(n / 5) * 5));
}

/** Задержка начала автоповтора стрелок влево/вправо, мс. */
function clampRepeatDelay(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.repeatDelay;
  const clamped = Math.max(REPEAT_DELAY_MIN, Math.min(REPEAT_DELAY_MAX, n));
  return Math.round(clamped / REPEAT_DELAY_STEP) * REPEAT_DELAY_STEP;
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    music: typeof source.music === 'boolean' ? source.music : DEFAULT_SETTINGS.music,
    sfx: typeof source.sfx === 'boolean' ? source.sfx : DEFAULT_SETTINGS.sfx,
    volume: clampVolume(source.volume === undefined ? DEFAULT_SETTINGS.volume : source.volume),
    ghost: typeof source.ghost === 'boolean' ? source.ghost : DEFAULT_SETTINGS.ghost,
    grid: typeof source.grid === 'boolean' ? source.grid : DEFAULT_SETTINGS.grid,
    repeatDelay: clampRepeatDelay(source.repeatDelay === undefined ? DEFAULT_SETTINGS.repeatDelay : source.repeatDelay),
    difficulty: DIFFICULTIES[source.difficulty] ? source.difficulty : DEFAULT_SETTINGS.difficulty,
    nickname: normalizeNickname(source.nickname === undefined ? DEFAULT_SETTINGS.nickname : source.nickname),
  };
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return JSON.parse(text);
  } catch (error) {
    return null;
  }
}

function writeJsonAtomic(file, value) {
  ensureDataDir();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function loadSettings() {
  return normalizeSettings(readJson(SETTINGS_FILE));
}

function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  try {
    writeJsonAtomic(SETTINGS_FILE, normalized);
  } catch (error) {
    // Игра не должна падать из-за прав на запись: настройки останутся в памяти.
  }
  return normalized;
}

function emptyScores() {
  const scores = {};
  for (const diff of DIFFICULTY_ORDER) {
    scores[diff] = {};
    for (const mode of Object.keys(MODES)) scores[diff][mode] = null;
  }
  return scores;
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const score = Number(raw.score);
  if (!Number.isFinite(score) || score <= 0) return null;
  return {
    score: Math.floor(score),
    lines: Math.max(0, Math.floor(Number(raw.lines) || 0)),
    level: Math.max(1, Math.floor(Number(raw.level) || 1)),
    timeMs: Math.max(0, Math.floor(Number(raw.timeMs) || 0)),
    date: typeof raw.date === 'string' ? raw.date : '',
  };
}

function normalizeScores(raw) {
  const out = emptyScores();
  if (!raw || typeof raw !== 'object') return out;
  for (const diff of DIFFICULTY_ORDER) {
    for (const mode of Object.keys(MODES)) {
      out[diff][mode] = normalizeRecord(raw[diff] && raw[diff][mode]);
    }
  }
  return out;
}

function loadScores() {
  return normalizeScores(readJson(SCORES_FILE));
}

function saveScores(scores) {
  try {
    writeJsonAtomic(SCORES_FILE, normalizeScores(scores));
  } catch (error) {
    // Аналогично настройкам: не роняем игру из-за файловой системы.
  }
}

/**
 * Обновляет рекорд для пары «сложность + режим».
 * Возвращает { newRecord, best } — best это запись рекорда или null.
 */
function recordResult(mode, difficulty, result) {
  if (!DIFFICULTIES[difficulty] || !MODES[mode]) return { newRecord: false, best: null };
  const scores = loadScores();
  const previous = scores[difficulty][mode];
  const candidate = normalizeRecord({
    score: result.score,
    lines: result.lines,
    level: result.level,
    timeMs: result.timeMs,
    date: new Date().toISOString(),
  });

  if (!candidate) {
    return { newRecord: false, best: previous };
  }

  const better =
    !previous ||
    candidate.score > previous.score ||
    (candidate.score === previous.score && candidate.timeMs > 0 && candidate.timeMs < previous.timeMs);

  if (!better) {
    return { newRecord: false, best: previous };
  }

  scores[difficulty][mode] = candidate;
  saveScores(scores);
  return { newRecord: true, best: candidate };
}

function getBest(mode, difficulty) {
  const scores = loadScores();
  return (scores[difficulty] && scores[difficulty][mode]) || null;
}

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  SETTINGS_FILE,
  SCORES_FILE,
  DEFAULT_SETTINGS,
  NICKNAME_MAX_LEN,
  DEFAULT_NICKNAME,
  REPEAT_DELAY_MIN,
  REPEAT_DELAY_MAX,
  REPEAT_DELAY_STEP,
  DEFAULT_REPEAT_DELAY,
  clampVolume,
  clampRepeatDelay,
  normalizeNickname,
  normalizeSettings,
  loadSettings,
  saveSettings,
  emptyScores,
  normalizeScores,
  loadScores,
  saveScores,
  recordResult,
  getBest,
};
