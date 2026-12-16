'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { KeyDecoder } = require('../src/main');
const { KeyState } = require('../src/keys');

function collect() {
  const events = [];
  const decoder = new KeyDecoder((name, ch) => events.push({ name, ch }));
  return { events, decoder };
}

function feed(decoder, bytes) {
  decoder.feed(Buffer.from(bytes, 'utf8'));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('стрелки в ANSI-последовательностях', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[A');
  feed(decoder, '\x1b[B');
  feed(decoder, '\x1b[C');
  feed(decoder, '\x1b[D');
  assert.deepEqual(events.map((e) => e.name), ['up', 'down', 'right', 'left']);
});

test('несколько клавиш в одном чанке и Enter/пробел/Backspace', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[B\r \x7f\x03');
  assert.deepEqual(events.map((e) => e.name), ['down', 'enter', 'space', 'backspace', 'ctrl+c']);
});

test('кириллица и латиница передаются как char', () => {
  const { events, decoder } = collect();
  feed(decoder, 'xZяП');
  assert.deepEqual(events, [
    { name: 'char', ch: 'x' },
    { name: 'char', ch: 'Z' },
    { name: 'char', ch: 'я' },
    { name: 'char', ch: 'П' },
  ]);
});

test('разорванная ANSI-последовательность собирается из двух чанков', async () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[');
  assert.equal(events.length, 0, 'последовательность ещё не завершена');
  await sleep(10);
  feed(decoder, 'B');
  assert.deepEqual(events.map((e) => e.name), ['down']);
  assert.equal(decoder.buf, '');
});

test('модифицированные стрелки (CSI с параметрами) распознаются по финальному байту', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[1;5C');
  feed(decoder, '\x1b[1;2A');
  assert.deepEqual(events.map((e) => e.name), ['right', 'up']);
});

test('одиночный Escape срабатывает после короткой задержки', async () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b');
  assert.equal(events.length, 0, 'ждём, не начало ли это последовательности');
  await sleep(60);
  assert.deepEqual(events.map((e) => e.name), ['escape']);
  assert.equal(decoder.buf, '');
});

test('Escape перед обычным символом не теряет символ', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1bq');
  assert.deepEqual(events, [
    { name: 'escape', ch: '' },
    { name: 'char', ch: 'q' },
  ]);
});

test('clear() отменяет отложенный Escape', async () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b');
  decoder.clear();
  await sleep(55);
  assert.equal(events.length, 0);
});

test('PageUp / PageDown / Home / End распознаются', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[5~');
  feed(decoder, '\x1b[6~');
  feed(decoder, '\x1b[H');
  feed(decoder, '\x1b[F');
  assert.deepEqual(events.map((e) => e.name), ['pageup', 'pagedown', 'home', 'end']);
});

test('KeyState разбирает события KeyHost построчно и склеивает разорванные чанки', () => {
  const fake = Object.create(KeyState.prototype);
  fake.buffer = '';
  const events = [];
  fake.emit = (name) => events.push(name);
  fake.onData('left_down\nleft_move\nright_move\nleft_up\nright_');
  fake.onData('up\n\nleft_move\n');
  assert.deepEqual(events, ['left_down', 'left_move', 'right_move', 'left_up', 'right_up', 'left_move']);
});

test('KeyState.setRepeatDelay отправляет команду delay и игнорирует недоступный процесс', () => {
  const fake = Object.create(KeyState.prototype);
  const writes = [];
  fake.proc = { stdin: { writable: true, write: (line) => writes.push(line) } };
  fake.setRepeatDelay(250);
  fake.setRepeatDelay('invalid');
  fake.setRepeatDelay(-10);
  assert.deepEqual(writes, ['delay 250\n', 'delay 0\n', 'delay 0\n']);
  fake.proc = null;
  fake.setRepeatDelay(300);
  assert.equal(writes.length, 3);
});

test('неизвестные последовательности игнорируются', () => {
  const { events, decoder } = collect();
  feed(decoder, '\x1b[9~');
  feed(decoder, '\x1bOP');
  feed(decoder, 'a');
  assert.deepEqual(events, [{ name: 'char', ch: 'a' }]);
});
