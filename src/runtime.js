'use strict';

/**
 * Слой путей и встроенных ресурсов для обычного запуска (Node + исходники)
 * и упакованного Windows-exe (Node SEA).
 *
 * В исходниках всё лежит рядом с проектом (assets/, bin/, data/).
 * В упакованном exe WAV-файлы и AudioHost.exe встроены в исполняемый файл
 * и при первом запуске извлекаются в %LOCALAPPDATA%\TetrUI\runtime\<buildId>,
 * а настройки и рекорды всегда хранятся в %LOCALAPPDATA%\TetrUI\data.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP_DIR_NAME = 'TetrUI';
const EXPECTED_AUDIO_FILES = 29;

let seaChecked = false;
let seaModule = null;
let resourcesCache = null;
let extractionProblems = [];

function getSea() {
  if (seaChecked) return seaModule;
  seaChecked = true;
  try {
    const sea = require('node:sea');
    if (sea && typeof sea.isSea === 'function' && sea.isSea()) seaModule = sea;
  } catch (error) {
    seaModule = null;
  }
  return seaModule;
}

function isPackaged() {
  return Boolean(getSea());
}

function getRootDir() {
  // В упакованном exe исходников рядом нет — корнем считаем папку exe.
  if (isPackaged()) return path.dirname(process.execPath);
  return path.resolve(__dirname, '..');
}

function getLocalAppDataDir() {
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  return path.join(os.homedir(), 'AppData', 'Local');
}

function getAppDataRoot() {
  return path.join(getLocalAppDataDir(), APP_DIR_NAME);
}

function getDataDir() {
  if (process.env.TETRIS_DATA_DIR) return path.resolve(process.env.TETRIS_DATA_DIR);
  if (isPackaged()) return path.join(getAppDataRoot(), 'data');
  return path.join(getRootDir(), 'data');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function readManifest(sea) {
  const raw = sea.getAsset('asset-manifest.json');
  const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  const manifest = JSON.parse(text);
  if (!manifest || !Array.isArray(manifest.audio) || !manifest.audioHost || !manifest.keyHost) {
    throw new Error('В exe отсутствует корректный манифест встроенных ресурсов');
  }
  return manifest;
}

function writeFileAtomic(targetPath, buffer) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmp, buffer);
  try {
    fs.renameSync(tmp, targetPath);
  } catch (error) {
    // Другой экземпляр игры мог одновременно извлечь этот же файл.
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch (inner) {
      // ignore
    }
    if (!fs.existsSync(targetPath)) throw error;
  }
}

function ensureEmbeddedAsset(sea, key, targetPath, expectedSize) {
  try {
    if (fs.existsSync(targetPath)) {
      const stat = fs.statSync(targetPath);
      if (stat.isFile() && stat.size === expectedSize) return;
    }
    const raw = sea.getRawAsset(key);
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (expectedSize && buffer.length !== expectedSize) {
      throw new Error(`Размер встроенного ресурса ${key} не совпадает с манифестом`);
    }
    writeFileAtomic(targetPath, buffer);
  } catch (error) {
    extractionProblems.push(`${key}: ${error && error.message ? error.message : error}`);
  }
}

function getResources() {
  if (resourcesCache) return resourcesCache;

  const sea = getSea();
  if (!sea) {
    const root = getRootDir();
    resourcesCache = {
      packaged: false,
      runtimeDir: null,
      audioDir: path.join(root, 'assets', 'audio'),
      audioHostPath: path.join(root, 'bin', 'AudioHost.exe'),
      keyHostPath: path.join(root, 'bin', 'KeyHost.exe'),
      buildId: null,
    };
    return resourcesCache;
  }

  extractionProblems = [];
  let manifest = null;
  try {
    manifest = readManifest(sea);
  } catch (error) {
    extractionProblems.push(error && error.message ? error.message : String(error));
  }

  const buildId = manifest && manifest.buildId ? String(manifest.buildId) : 'current';
  const runtimeDir = path.join(getAppDataRoot(), 'runtime', buildId);
  const audioDir = path.join(runtimeDir, 'audio');
  const audioHostPath = path.join(runtimeDir, 'bin', 'AudioHost.exe');
  const keyHostPath = path.join(runtimeDir, 'bin', 'KeyHost.exe');

  if (manifest) {
    for (const entry of manifest.audio) {
      const target = path.join(audioDir, path.basename(entry.name || entry.key));
      ensureEmbeddedAsset(sea, entry.key, target, entry.size);
    }
    ensureEmbeddedAsset(sea, manifest.audioHost.key, audioHostPath, manifest.audioHost.size);
    ensureEmbeddedAsset(sea, manifest.keyHost.key, keyHostPath, manifest.keyHost.size);
  }

  resourcesCache = {
    packaged: true,
    runtimeDir,
    audioDir,
    audioHostPath,
    keyHostPath,
    buildId,
    manifest,
  };
  return resourcesCache;
}

function checkWavHeader(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const header = Buffer.alloc(12);
      const read = fs.readSync(fd, header, 0, 12, 0);
      if (read < 12) return false;
      return header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WAVE';
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return false;
  }
}

/** Самодиагностика упакованного/исходного запуска без TTY (используется в CI и при --self-test). */
function runSelfTest() {
  const lines = [];
  const problems = [];
  const add = (ok, text) => {
    lines.push(`${ok ? 'OK' : 'FAIL'}  ${text}`);
    if (!ok) problems.push(text);
  };

  const packaged = isPackaged();
  add(true, `mode: ${packaged ? 'packaged (SEA)' : 'dev (node src/main.js)'}`);
  add(true, `version: ${require('../package.json').version}`);

  const resources = getResources();
  const wavFiles = [];
  if (resources.packaged) {
    for (const entry of (resources.manifest && resources.manifest.audio) || []) {
      wavFiles.push(path.join(resources.audioDir, path.basename(entry.name || entry.key)));
    }
  } else {
    try {
      for (const name of fs.readdirSync(resources.audioDir)) {
        if (name.toLowerCase().endsWith('.wav')) wavFiles.push(path.join(resources.audioDir, name));
      }
    } catch (error) {
      problems.push(`audio dir: ${error.message}`);
    }
  }
  const badWavs = wavFiles.filter((file) => !fs.existsSync(file) || fs.statSync(file).size <= 1000 || !checkWavHeader(file));
  add(
    wavFiles.length === EXPECTED_AUDIO_FILES && badWavs.length === 0,
    `audio files: ${wavFiles.length}/${EXPECTED_AUDIO_FILES}, invalid: ${badWavs.length}`,
  );

  let hostOk = false;
  try {
    hostOk = fs.existsSync(resources.audioHostPath) && fs.statSync(resources.audioHostPath).size > 1000;
  } catch (error) {
    hostOk = false;
  }
  add(hostOk, `AudioHost.exe: ${hostOk ? resources.audioHostPath : 'не найден'}`);

  let keyHostOk = false;
  try {
    keyHostOk = fs.existsSync(resources.keyHostPath) && fs.statSync(resources.keyHostPath).size > 1000;
  } catch (error) {
    keyHostOk = false;
  }
  add(keyHostOk, `KeyHost.exe: ${keyHostOk ? resources.keyHostPath : 'не найден'}`);

  if (resources.packaged && extractionProblems.length > 0) {
    add(false, `extraction problems: ${extractionProblems.join('; ')}`);
  }

  let dataOk = false;
  const dataDir = getDataDir();
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const probe = path.join(dataDir, `.selftest-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(probe, 'ok');
    const content = fs.readFileSync(probe, 'utf8');
    fs.unlinkSync(probe);
    dataOk = content === 'ok';
  } catch (error) {
    dataOk = false;
    lines.push(`data dir error: ${error && error.message ? error.message : error}`);
  }
  add(dataOk, `data dir writable: ${dataDir}`);

  try {
    const net = require('./net');
    const tetris = require('./tetris');
    add(
      typeof net.getDiscoveryPort === 'function' && typeof net.LobbyHost === 'function' && typeof tetris.Game === 'function',
      'core modules: net + tetris loaded',
    );
  } catch (error) {
    add(false, `core modules: ${error && error.message ? error.message : error}`);
  }

  return { ok: problems.length === 0, lines, problems };
}

module.exports = {
  APP_DIR_NAME,
  EXPECTED_AUDIO_FILES,
  isPackaged,
  getRootDir,
  getLocalAppDataDir,
  getAppDataRoot,
  getDataDir,
  getResources,
  runSelfTest,
};
