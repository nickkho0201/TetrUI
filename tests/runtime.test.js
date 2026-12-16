'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tetrui-runtime-'));
process.env.TETRIS_DATA_DIR = tempDir;

const runtime = require('../src/runtime');
const PKG = require('../package.json');

test.after(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (error) {
    // ignore
  }
});

test('runtime в режиме исходников: пути к ассетам, данным и self-test', () => {
  assert.equal(runtime.isPackaged(), false);
  assert.equal(runtime.getDataDir(), tempDir);

  const resources = runtime.getResources();
  assert.equal(resources.packaged, false);
  assert.equal(resources.audioDir, path.join(runtime.getRootDir(), 'assets', 'audio'));
  assert.equal(resources.audioHostPath, path.join(runtime.getRootDir(), 'bin', 'AudioHost.exe'));
  assert.ok(fs.existsSync(resources.audioHostPath));
  assert.equal(resources.keyHostPath, path.join(runtime.getRootDir(), 'bin', 'KeyHost.exe'));
  assert.ok(fs.existsSync(resources.keyHostPath));

  const result = runtime.runSelfTest();
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.ok(result.lines.some((line) => line.includes('audio files: 29/29')));
  assert.ok(result.lines.some((line) => line.includes('AudioHost.exe')));
  assert.ok(result.lines.some((line) => line.includes('KeyHost.exe')));
  assert.ok(result.lines.some((line) => line.includes('data dir writable')));
  // self-test не оставляет мусора в каталоге данных.
  assert.deepEqual(fs.readdirSync(tempDir), []);
});

test('CLI-флаги --version и --self-test работают без TTY', () => {
  const mainJs = path.join(runtime.getRootDir(), 'src', 'main.js');

  const version = spawnSync(process.execPath, [mainJs, '--version'], { encoding: 'utf8' });
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), `TetrUI ${PKG.version}`);

  const selfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tetrui-cli-selftest-'));
  try {
    const self = spawnSync(process.execPath, [mainJs, '--self-test'], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { TETRIS_DATA_DIR: selfDir }),
    });
    assert.equal(self.status, 0, self.stderr);
    assert.match(self.stdout, /SELF-TEST OK/);
    assert.match(self.stdout, /mode: dev/);
  } finally {
    fs.rmSync(selfDir, { recursive: true, force: true });
  }
});

test('упаковочные файлы проекта на месте', () => {
  for (const rel of [
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'assets/icon.ico',
    'src/runtime.js',
    'tools/build-exe.js',
    'tools/make-icon.js',
    'scripts/install.ps1',
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
  ]) {
    assert.ok(fs.existsSync(path.join(runtime.getRootDir(), rel)), `нет файла ${rel}`);
  }
  assert.equal(PKG.license, 'MIT');
  assert.equal(PKG.version, '0.0.1');
});
