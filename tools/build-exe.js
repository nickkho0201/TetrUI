'use strict';

/**
 * Сборка portable Windows-exe TetrUI (Node.js SEA).
 *
 * Требования: Windows x64, Node.js 22+ (для rcedit/SEA), установленные devDependencies.
 * Шаги: esbuild-бандл -> манифест ассетов -> SEA blob -> копия node.exe ->
 * удаление старой подписи -> rcedit (иконка/версия) -> postject -> SHA-256 + install.ps1.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const esbuild = require('esbuild');
const { inject } = require('postject');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = require('../package.json');
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const EXE_NAME = 'TetrUI.exe';
const DEFAULT_REPO = 'nickkho0201/TetrUI';

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

function copyNodeRuntime(dest) {
  fs.copyFileSync(process.execPath, dest);
}

/** Убирает Authenticode-подпись (certificate table) из PE-файла, чтобы postject не оставлял битую подпись. */
function stripAuthenticode(exePath) {
  const original = fs.readFileSync(exePath);
  if (original.length < 0x100 || original.readUInt16LE(0) !== 0x5a4d) return false;
  const peOff = original.readUInt32LE(0x3c);
  if (peOff + 24 > original.length || original.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') return false;
  const optOff = peOff + 24;
  const magic = original.readUInt16LE(optOff);
  const pe32Plus = magic === 0x20b;
  if (!pe32Plus && magic !== 0x10b) return false;
  const ddOff = optOff + (pe32Plus ? 112 : 96);
  const numDirs = original.readUInt32LE(optOff + (pe32Plus ? 108 : 92));
  if (numDirs <= 4 || ddOff + 40 > original.length) return false;
  const secEntryOff = ddOff + 4 * 8;
  const certOffset = original.readUInt32LE(secEntryOff);
  const certSize = original.readUInt32LE(secEntryOff + 4);
  if (!certOffset || !certSize) return false;
  if (certOffset + certSize > original.length) return false;
  const trimmed = Buffer.from(original.subarray(0, certOffset));
  trimmed.writeUInt32LE(0, secEntryOff);
  trimmed.writeUInt32LE(0, secEntryOff + 4);
  fs.writeFileSync(exePath, trimmed);
  return true;
}

function buildManifest() {
  const audioDir = path.join(ROOT, 'assets', 'audio');
  const names = fs
    .readdirSync(audioDir)
    .filter((name) => name.toLowerCase().endsWith('.wav'))
    .sort();
  if (names.length === 0) throw new Error('Не найдены WAV-файлы в assets/audio');
  const audio = names.map((name) => {
    const file = path.join(audioDir, name);
    const data = fs.readFileSync(file);
    return {
      name,
      key: `assets/audio/${name}`,
      file,
      size: data.length,
      sha256: sha256Buffer(data),
    };
  });
  const hostFile = path.join(ROOT, 'bin', 'AudioHost.exe');
  const hostData = fs.readFileSync(hostFile);
  const audioHost = {
    key: 'bin/AudioHost.exe',
    file: hostFile,
    size: hostData.length,
    sha256: sha256Buffer(hostData),
  };
  const keyHostFile = path.join(ROOT, 'bin', 'KeyHost.exe');
  const keyHostData = fs.readFileSync(keyHostFile);
  const keyHost = {
    key: 'bin/KeyHost.exe',
    file: keyHostFile,
    size: keyHostData.length,
    sha256: sha256Buffer(keyHostData),
  };
  const buildId = sha256Buffer(
    Buffer.from(
      JSON.stringify({
        version: PKG.version,
        audio: audio.map((a) => `${a.name}:${a.size}:${a.sha256}`),
        host: `${audioHost.size}:${audioHost.sha256}`,
        keyHost: `${keyHost.size}:${keyHost.sha256}`,
      }),
    ),
  ).slice(0, 12);

  const manifest = {
    name: 'TetrUI',
    version: PKG.version,
    buildId,
    audio: audio.map(({ name, key, size, sha256 }) => ({ name, key, size, sha256 })),
    audioHost: { key: audioHost.key, size: audioHost.size, sha256: audioHost.sha256 },
    keyHost: { key: keyHost.key, size: keyHost.size, sha256: keyHost.sha256 },
  };
  return {
    manifest,
    audioFiles: audio.map((a) => ({ key: a.key, file: a.file })),
    audioHostFile: audioHost.file,
    keyHostFile: keyHost.file,
  };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('Сборка TetrUI.exe возможна только на Windows (нужен Windows-бинарник node.exe).');
  }
  if (!fs.existsSync(path.join(ROOT, 'bin', 'AudioHost.exe'))) {
    throw new Error('Не найден bin/AudioHost.exe. Соберите его через scripts\\build-audio.cmd.');
  }
  if (!fs.existsSync(path.join(ROOT, 'bin', 'KeyHost.exe'))) {
    throw new Error('Не найден bin/KeyHost.exe. Соберите его через scripts\\build-audio.cmd.');
  }
  if (!fs.existsSync(path.join(ROOT, 'assets', 'icon.ico'))) {
    throw new Error('Не найдена иконка assets/icon.ico. Запустите: node tools\\make-icon.js');
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  const bundlePath = path.join(DIST, 'tetrui-bundle.js');
  const blobPath = path.join(DIST, 'sea-prep.blob');
  const exePath = path.join(DIST, EXE_NAME);
  const manifestPath = path.join(DIST, 'asset-manifest.json');
  const seaConfigPath = path.join(DIST, 'sea-config.json');

  console.log('[1/7] Сборка JS-бандла (esbuild)...');
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'main.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['node:sea'],
    outfile: bundlePath,
    legalComments: 'none',
    logLevel: 'warning',
  });

  console.log('[2/7] Подготовка манифеста встроенных ассетов...');
  const { manifest, audioFiles, audioHostFile, keyHostFile } = buildManifest();
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const seaAssets = { 'asset-manifest.json': manifestPath };
  for (const item of audioFiles) seaAssets[item.key] = item.file;
  seaAssets[manifest.audioHost.key] = audioHostFile;
  seaAssets[manifest.keyHost.key] = keyHostFile;
  const seaConfig = {
    main: bundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets: seaAssets,
  };
  fs.writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`, 'utf8');

  console.log('[3/7] Генерация SEA blob...');
  const seaRun = spawnSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (seaRun.status !== 0 || !fs.existsSync(blobPath)) {
    throw new Error('Не удалось сгенерировать SEA blob');
  }

  console.log('[4/7] Копирование node.exe и удаление старой подписи...');
  copyNodeRuntime(exePath);
  const stripped = stripAuthenticode(exePath);
  console.log(stripped ? '      Authenticode-подпись node.exe удалена.' : '      Подпись node.exe отсутствует, продолжаем.');

  console.log('[5/7] Установка иконки и метаданных (rcedit)...');
  try {
    const { rcedit } = await import('rcedit');
    await rcedit(exePath, {
      icon: path.join(ROOT, 'assets', 'icon.ico'),
      'file-version': `${PKG.version}.0`,
      'product-version': PKG.version,
      'version-string': {
        ProductName: 'TetrUI',
        FileDescription: 'TetrUI - Тетрис в терминале',
        CompanyName: 'TetrUI contributors',
        LegalCopyright: 'MIT License',
        OriginalFilename: EXE_NAME,
        InternalName: 'TetrUI',
      },
    });
  } catch (error) {
    throw new Error(`rcedit не смог обновить ресурсы exe: ${error && error.message ? error.message : error}`);
  }

  console.log('[6/7] Внедрение SEA blob (postject)...');
  await inject(exePath, 'NODE_SEA_BLOB', fs.readFileSync(blobPath), { sentinelFuse: SEA_FUSE });

  console.log('[7/7] Контрольная сумма и install.ps1...');
  const exeHash = sha256File(exePath);
  const checksumPath = path.join(DIST, `${EXE_NAME}.sha256`);
  fs.writeFileSync(checksumPath, `${exeHash}  ${EXE_NAME}\n`, 'utf8');

  const repo = (process.env.GITHUB_REPOSITORY || DEFAULT_REPO).trim();
  const installSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'install.ps1'), 'utf8');
  const installOut = installSrc.replace(/__REPO__/g, repo);
  fs.writeFileSync(path.join(DIST, 'install.ps1'), installOut, 'utf8');

  // Промежуточные файлы SEA в релиз не нужны.
  fs.rmSync(bundlePath, { force: true });
  fs.rmSync(blobPath, { force: true });
  fs.rmSync(seaConfigPath, { force: true });
  fs.rmSync(manifestPath, { force: true });

  const sizeMb = (fs.statSync(exePath).size / (1024 * 1024)).toFixed(1);
  console.log('');
  console.log(`Готово: ${path.relative(ROOT, exePath)} (${sizeMb} МБ, версия ${PKG.version}, repo ${repo})`);
  console.log(`SHA-256: ${exeHash}`);
  console.log(`Файлы: ${DIST}`);
}

main().catch((error) => {
  console.error(`\nОшибка сборки: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
