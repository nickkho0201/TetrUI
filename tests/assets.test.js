'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(ROOT, 'assets', 'audio');

const EXPECTED_SFX = [
  'drop',
  'harddrop',
  'lock',
  'rotate',
  'move',
  'line1',
  'line2',
  'line3',
  'line4',
  'levelup',
  'gameover',
  'victory',
  'newrecord',
  'countdown',
  'go',
  'ui_move',
  'ui_select',
  'ui_back',
  'ui_pause',
  'ui_unpause',
  'spawn_I',
  'spawn_O',
  'spawn_T',
  'spawn_S',
  'spawn_Z',
  'spawn_J',
  'spawn_L',
];

function readWav(name) {
  const buffer = fs.readFileSync(path.join(AUDIO_DIR, name));
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF', `${name}: RIFF`);
  assert.equal(buffer.toString('ascii', 8, 12), 'WAVE', `${name}: WAVE`);
  assert.equal(buffer.toString('ascii', 12, 16), 'fmt ', `${name}: fmt`);
  const fmtSize = buffer.readUInt32LE(16);
  const formatTag = buffer.readUInt16LE(20);
  const channels = buffer.readUInt16LE(22);
  const sampleRate = buffer.readUInt32LE(24);
  const bits = buffer.readUInt16LE(34);
  const dataTag = buffer.toString('ascii', 20 + fmtSize, 24 + fmtSize);
  const dataSize = buffer.readUInt32LE(24 + fmtSize);
  const data = buffer.subarray(28 + fmtSize, 28 + fmtSize + dataSize);
  return { buffer, formatTag, channels, sampleRate, bits, dataTag, dataSize, data };
}

test('все 29 звуковых файлов на месте', () => {
  const files = fs.readdirSync(AUDIO_DIR).filter((f) => f.endsWith('.wav')).sort();
  const expected = ['music_game.wav', 'music_menu.wav', ...EXPECTED_SFX.map((n) => `${n}.wav`)].sort();
  assert.deepEqual(files, expected);
});

test('WAV-файлы корректны: PCM, 44100 Гц, 16 бит, моно, не тишина', () => {
  for (const file of fs.readdirSync(AUDIO_DIR).filter((f) => f.endsWith('.wav'))) {
    const wav = readWav(file);
    assert.equal(wav.formatTag, 1, `${file}: PCM`);
    assert.equal(wav.channels, 1, `${file}: моно`);
    assert.equal(wav.sampleRate, 44100, `${file}: частота`);
    assert.equal(wav.bits, 16, `${file}: разрядность`);
    assert.equal(wav.dataTag, 'data', `${file}: чанк data`);
    assert.ok(wav.dataSize > 1000, `${file}: слишком короткий`);
    assert.equal(wav.data.length, wav.dataSize);

    let peak = 0;
    let sumSquares = 0;
    const samples = wav.dataSize / 2;
    for (let i = 0; i < samples; i += 1) {
      const v = wav.data.readInt16LE(i * 2) / 32768;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
      sumSquares += v * v;
    }
    const rms = Math.sqrt(sumSquares / samples);
    assert.ok(peak > 0.5 && peak <= 1, `${file}: пик ${peak}`);
    assert.ok(rms > 0.02, `${file}: слишком тихий (${rms})`);
  }
});

test('две музыкальные темы длятся достаточно долго и различаются', () => {
  const menu = readWav('music_menu.wav');
  const game = readWav('music_game.wav');
  const menuSeconds = menu.dataSize / 2 / 44100;
  const gameSeconds = game.dataSize / 2 / 44100;
  assert.ok(menuSeconds > 30, `тема меню ${menuSeconds} с`);
  assert.ok(gameSeconds > 35, `игровая тема ${gameSeconds} с`);
  assert.notEqual(menu.data.length, game.data.length);
  assert.notDeepEqual(menu.data.subarray(0, 4000), game.data.subarray(0, 4000));
});

test('у каждой из семи фигур свой отдельный звук появления', () => {
  const signatures = new Set();
  for (const type of ['I', 'O', 'T', 'S', 'Z', 'J', 'L']) {
    const wav = readWav(`spawn_${type}.wav`);
    // Подпись: длина + выборка первых 32 отсчётов DATA.
    const sig = `${wav.dataSize}:${Array.from(wav.data.subarray(0, 64)).join(',')}`;
    assert.ok(!signatures.has(sig), `spawn_${type}.wav совпадает с другим звуком`);
    signatures.add(sig);
  }
  assert.equal(signatures.size, 7);
});

test('есть отдельные звуки падения, жёсткого сброса, фиксации и линий', () => {
  const drop = readWav('drop.wav');
  const harddrop = readWav('harddrop.wav');
  const lock = readWav('lock.wav');
  assert.ok(drop.dataSize < harddrop.dataSize);
  assert.notEqual(lock.dataSize, harddrop.dataSize);
  for (const name of ['line1.wav', 'line2.wav', 'line3.wav', 'line4.wav']) {
    assert.ok(readWav(name).dataSize > 10000);
  }
  assert.ok(readWav('line4.wav').dataSize > readWav('line1.wav').dataSize);
});

test('исполняемые и вспомогательные файлы проекта на месте', () => {
  for (const rel of [
    'Tetris.bat',
    'Играть.bat',
    'bin/AudioHost.exe',
    'audio/AudioHost.cs',
    'bin/KeyHost.exe',
    'input/KeyHost.cs',
    'scripts/build-audio.cmd',
    'src/main.js',
    'src/tetris.js',
    'src/tui.js',
    'src/audio.js',
    'src/render.js',
    'src/storage.js',
    'tools/generate-audio.js',
    'README.md',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `нет файла ${rel}`);
  }
  const host = fs.readFileSync(path.join(ROOT, 'bin', 'AudioHost.exe'));
  assert.ok(host.length > 4000, 'AudioHost.exe выглядит пустым');
  assert.equal(host.subarray(0, 2).toString('ascii'), 'MZ', 'AudioHost.exe должен быть PE-файлом Windows');
  const keyHost = fs.readFileSync(path.join(ROOT, 'bin', 'KeyHost.exe'));
  assert.ok(keyHost.length > 2000, 'KeyHost.exe выглядит пустым');
  assert.equal(keyHost.subarray(0, 2).toString('ascii'), 'MZ', 'KeyHost.exe должен быть PE-файлом Windows');
});
