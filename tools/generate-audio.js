'use strict';

/**
 * Процедурный 8-битный синтезатор для TETRIS TUI.
 * Генерирует все WAV-файлы в assets/audio: две музыкальные темы и звуковые эффекты.
 * Запуск: node tools/generate-audio.js
 */

const fs = require('fs');
const path = require('path');

const SR = 44100;
const OUT_DIR = path.join(__dirname, '..', 'assets', 'audio');
const TWO_PI = Math.PI * 2;

// ---------------------------------------------------------------------------
// Ноты
// ---------------------------------------------------------------------------

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function noteToMidi(name) {
  const match = /^([A-G])([#b]?)(-?\d+)$/.exec(name);
  if (!match) throw new Error(`Некорректная нота: ${name}`);
  const base = SEMITONES[match[1]];
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  const octave = Number(match[3]);
  return (octave + 1) * 12 + base + accidental;
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function noteFreq(name) {
  return midiToFreq(noteToMidi(name));
}

function shiftNote(name, semitones) {
  return midiToFreq(noteToMidi(name) + semitones);
}

// ---------------------------------------------------------------------------
// Базовые осцилляторы и огибающие
// ---------------------------------------------------------------------------

function triangleSample(p) {
  if (p < 0.25) return 4 * p;
  if (p < 0.75) return 2 - 4 * p;
  return 4 * p - 4;
}

/**
 * Один тон с ADSR-огибающей. dur — полная длительность звучания (включая release).
 * square с duty != 0.5 вычитает постоянную составляющую, чтобы не было щелчков.
 */
function renderTone(opts) {
  const {
    freq,
    dur,
    wave = 'square',
    duty = 0.5,
    vol = 0.3,
    attack = 0.003,
    decay = 0.06,
    sustain = 0.6,
    release = 0.02,
    freqTo = null,
    slideTime = null,
    vibrato = 0,
    vibratoRate = 6,
    vibratoDelay = 0,
  } = opts;

  const length = Math.max(1, Math.round(dur * SR));
  const out = new Float32Array(length);
  const slideDur = slideTime || dur;
  const dc = 2 * duty - 1;
  const dutyScale = duty === 0.5 ? 1 : 0.82;
  let phase = 0;

  for (let i = 0; i < length; i += 1) {
    const t = i / SR;
    const remain = dur - t;

    let env;
    if (t < attack) env = t / attack;
    else env = sustain + (1 - sustain) * Math.exp(-((t - attack) / Math.max(1e-4, decay)) * 2.5);
    if (remain < release) env *= Math.max(0, remain / release);

    let f = freq;
    if (freqTo) f = freq * Math.pow(freqTo / freq, Math.min(1, t / slideDur));
    if (vibrato && t > vibratoDelay) {
      const ramp = Math.min(1, (t - vibratoDelay) / 0.05);
      f *= 1 + vibrato * ramp * Math.sin(TWO_PI * vibratoRate * t);
    }

    let sample;
    if (wave === 'square') {
      const raw = phase < duty ? 1 : -1;
      sample = (raw - dc) * dutyScale;
    } else if (wave === 'triangle') {
      sample = triangleSample(phase);
    } else if (wave === 'saw') {
      sample = 2 * phase - 1;
    } else {
      sample = Math.sin(TWO_PI * phase);
    }

    out[i] = sample * env * vol;

    phase += f / SR;
    if (phase >= 1) phase -= Math.floor(phase);
  }

  return out;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Шумовой всплеск (перкуссия, «искры», щелчки). */
function renderNoise(opts) {
  const { dur, vol = 0.3, decay = 0.05, highpass = false, lowpass = 0, seed = 1, attack = 0.001, release = 0.012 } = opts;
  const length = Math.max(1, Math.round(dur * SR));
  const out = new Float32Array(length);
  const rng = mulberry32(seed);
  let prev = 0;
  let lp = 0;
  const lpCoef = lowpass > 0 ? 1 - Math.exp((-TWO_PI * lowpass) / SR) : 1;

  for (let i = 0; i < length; i += 1) {
    const t = i / SR;
    let x = rng() * 2 - 1;
    const raw = x;
    if (highpass) {
      x = x - prev;
      prev = raw;
    }
    lp += lpCoef * (x - lp);
    x = lp;

    let env = Math.exp(-t / Math.max(1e-4, decay) * 2.2);
    if (t < attack) env *= t / attack;
    const remain = dur - t;
    if (remain < release) env *= Math.max(0, remain / release);
    out[i] = x * env * vol;
  }
  return out;
}

function mixInto(dest, src, startSample = 0, gain = 1) {
  const start = Math.max(0, Math.round(startSample));
  const end = Math.min(dest.length, start + src.length);
  for (let i = start; i < end; i += 1) {
    dest[i] += src[i - start] * gain;
  }
  return dest;
}

function addTone(buf, atSec, spec, gain = 1) {
  return mixInto(buf, renderTone(spec), Math.round(atSec * SR), gain);
}

function removeDc(buf, from = 0, to = buf.length) {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += buf[i];
  const mean = sum / Math.max(1, to - from);
  for (let i = from; i < to; i += 1) buf[i] -= mean;
}

function peakOf(buf) {
  let peak = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const v = Math.abs(buf[i]);
    if (v > peak) peak = v;
  }
  return peak;
}

function normalize(buf, peak = 0.85) {
  const p = peakOf(buf);
  if (p > 1e-9) {
    const scale = peak / p;
    for (let i = 0; i < buf.length; i += 1) buf[i] *= scale;
  }
  return buf;
}

function fadeEdges(buf, fadeInMs = 1, fadeOutMs = 2) {
  const fin = Math.round((fadeInMs / 1000) * SR);
  const fout = Math.round((fadeOutMs / 1000) * SR);
  for (let i = 0; i < fin && i < buf.length; i += 1) buf[i] *= i / fin;
  for (let i = 0; i < fout && i < buf.length; i += 1) buf[buf.length - 1 - i] *= i / fout;
  return buf;
}

// ---------------------------------------------------------------------------
// WAV
// ---------------------------------------------------------------------------

function writeWav(fileName, samples) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const length = samples.length;
  const buffer = Buffer.alloc(44 + length * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + length * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(SR, 24);
  buffer.writeUInt32LE(SR * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(length * 2, 40);

  for (let i = 0; i < length; i += 1) {
    let v = samples[i];
    if (!Number.isFinite(v)) v = 0;
    if (v > 1) v = 1;
    else if (v < -1) v = -1;
    buffer.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }

  const fullPath = path.join(OUT_DIR, fileName);
  fs.writeFileSync(fullPath, buffer);
  return { file: fileName, seconds: length / SR, peak: peakOf(samples) };
}

// ---------------------------------------------------------------------------
// Инструменты для музыки
// ---------------------------------------------------------------------------

function createCtx(bpm, totalBeats, tailSeconds = 4) {
  const beatSec = 60 / bpm;
  const loopSamples = Math.round(totalBeats * beatSec * SR);
  const buf = new Float32Array(loopSamples + Math.round(tailSeconds * SR));
  return {
    bpm,
    beatSec,
    totalBeats,
    loopSamples,
    buf,
    at(beat) {
      return Math.round(beat * beatSec * SR);
    },
  };
}

function finalizeMusic(ctx, { lowpassHz = 9000, peak = 0.86 } = {}) {
  const { buf, loopSamples } = ctx;

  // Мягкий однополюсный фильтр поверх хвоста, затем сворачиваем хвост в начало петли.
  if (lowpassHz > 0) {
    const alpha = 1 - Math.exp((-TWO_PI * lowpassHz) / SR);
    let state = 0;
    for (let i = 0; i < buf.length; i += 1) {
      state += alpha * (buf[i] - state);
      buf[i] = state;
    }
  }

  for (let i = loopSamples; i < buf.length; i += 1) buf[i - loopSamples] += buf[i];

  const loop = buf.slice(0, loopSamples);
  removeDc(loop);
  // Плавные края только на случай остаточного щелчка на стыке петли.
  fadeEdges(loop, 1.5, 4);
  normalize(loop, peak);
  return loop;
}

/**
 * Последовательность нот из 8 восьмых долей в такте:
 * "E5 A5 C6 - B5 A5 - E5": нота, "-" продлевает, "." пауза.
 */
function eventsFromBars(bars) {
  const events = [];
  let beat = 0;
  for (const bar of bars) {
    const tokens = bar.trim().split(/\s+/);
    if (tokens.length !== 8) throw new Error(`В такте должно быть 8 долей: "${bar}"`);
    let previous = null;
    for (const token of tokens) {
      if (token === '-') {
        if (previous) previous.durBeats += 0.5;
      } else if (token === '.') {
        previous = null;
      } else {
        previous = { beat, durBeats: 0.5, note: token };
        events.push(previous);
      }
      beat += 0.5;
    }
  }
  return events;
}

function addEvents(buf, ctx, events, defaults, options = {}) {
  const { echo = null } = options;
  const play = (ev, shiftBeats, opts, gain) => {
    const spec = Object.assign({}, opts, {
      freq: noteFreq(ev.note),
      dur: ev.durBeats * ctx.beatSec * (opts.gate === undefined ? 0.9 : opts.gate),
    });
    addTone(buf, (ev.beat + shiftBeats) * ctx.beatSec, spec, gain);
  };

  for (const ev of events) {
    play(ev, 0, defaults, 1);
    if (echo) play(ev, echo.beats, echo.opts, echo.gain === undefined ? 1 : echo.gain);
  }
}

function addArpeggios(buf, ctx, chords, chordDefs, pattern, opts, gate = 0.72) {
  for (let bar = 0; bar < chords.length; bar += 1) {
    const tones = chordDefs[chords[bar]].arp;
    for (let step = 0; step < 16; step += 1) {
      const tone = tones[pattern[step] % tones.length];
      const beat = bar * 4 + step * 0.25;
      const spec = Object.assign({}, opts, {
        freq: noteFreq(tone),
        dur: 0.25 * ctx.beatSec * gate,
      });
      // Громкость чуть меняется по шагам — арпеджио звучит живее.
      const accent = step % 4 === 0 ? 1.0 : step % 2 === 0 ? 0.9 : 0.78;
      addTone(buf, beat * ctx.beatSec, spec, accent);
    }
  }
}

function addBass(buf, ctx, chords, chordDefs, pattern, opts, gate = 0.86) {
  for (let bar = 0; bar < chords.length; bar += 1) {
    const root = chordDefs[chords[bar]].root;
    for (let step = 0; step < 8; step += 1) {
      const offset = pattern[step];
      if (offset === null || offset === undefined) continue;
      const beat = bar * 4 + step * 0.5;
      const spec = Object.assign({}, opts, {
        freq: shiftNote(root, offset),
        dur: 0.5 * ctx.beatSec * gate,
      });
      addTone(buf, beat * ctx.beatSec, spec, 1);
    }
  }
}

function makeDrumKit() {
  const kick = new Float32Array(Math.round(0.2 * SR));
  mixInto(kick, renderTone({ freq: 165, freqTo: 42, slideTime: 0.09, dur: 0.18, wave: 'sine', vol: 0.95, attack: 0.001, decay: 0.06, sustain: 0.0, release: 0.03 }), 0);
  mixInto(kick, renderNoise({ dur: 0.02, vol: 0.25, decay: 0.004, seed: 3 }), 0);

  const snare = new Float32Array(Math.round(0.16 * SR));
  mixInto(snare, renderNoise({ dur: 0.14, vol: 0.5, decay: 0.035, highpass: true, seed: 7 }), 0);
  mixInto(snare, renderTone({ freq: 190, freqTo: 140, dur: 0.09, wave: 'triangle', vol: 0.35, attack: 0.001, decay: 0.03, sustain: 0.0, release: 0.02 }), 0);
  normalize(snare, 0.8);

  const hat = new Float32Array(Math.round(0.055 * SR));
  mixInto(hat, renderNoise({ dur: 0.055, vol: 0.35, decay: 0.011, highpass: true, seed: 11 }), 0);
  normalize(hat, 0.7);

  normalize(kick, 0.9);
  return { kick, snare, hat };
}

function addDrums(buf, ctx, bars, kit, pattern, gains) {
  const { kickSteps, snareSteps, hatSteps } = pattern;
  for (let bar = 0; bar < bars; bar += 1) {
    const barBeat = bar * 4;
    for (const step of kickSteps) mixInto(buf, kit.kick, ctx.at(barBeat + step * 0.25), gains.kick);
    for (const step of snareSteps) mixInto(buf, kit.snare, ctx.at(barBeat + step * 0.25), gains.snare);
    for (const step of hatSteps) mixInto(buf, kit.hat, ctx.at(barBeat + step * 0.25), gains.hat);
  }
}

// ---------------------------------------------------------------------------
// Аккомпанемент
// ---------------------------------------------------------------------------

const CHORDS = {
  Am: { root: 'A2', arp: ['A3', 'E4', 'A4', 'C5'] },
  F: { root: 'F2', arp: ['F3', 'C4', 'F4', 'A4'] },
  C: { root: 'C3', arp: ['C4', 'G4', 'C5', 'E5'] },
  G: { root: 'G2', arp: ['G3', 'D4', 'G4', 'B4'] },
  Dm: { root: 'D2', arp: ['D3', 'A3', 'D4', 'F4'] },
  E7: { root: 'E2', arp: ['E3', 'B3', 'E4', 'G#4'] },
};

const BASS_BOUNCE = [0, 0, 7, 0, 0, 12, 7, 0];
const ARP_PATTERN = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 3, 2, 1];

// ---------------------------------------------------------------------------
// Музыка меню: «Ледяной рассвет» (оригинальная тема)
// ---------------------------------------------------------------------------

function buildMenuTheme(out) {
  const bpm = 108;
  const chords = ['Am', 'F', 'C', 'G', 'Am', 'F', 'Dm', 'E7', 'F', 'G', 'Am', 'Am', 'F', 'G', 'C', 'E7'];
  const bars = chords.length;
  const ctx = createCtx(bpm, bars * 4, 4.5);
  const kit = makeDrumKit();

  const leadBars = [
    'E5 A5 C6 - B5 A5 - E5',
    'F5 A5 C6 - A5 G5 - F5',
    'E5 G5 C6 - B5 G5 - E5',
    'D5 G5 B5 - A5 G5 - D5',
    'E5 A5 C6 - E6 D6 C6 B5',
    'A5 C6 F6 - E6 C6 A5 -',
    'D5 F5 A5 - C6 A5 F5 -',
    'E5 G#5 B5 - D6 B5 G#5 -',
    'C6 - A5 - F5 A5 C6 -',
    'D6 - B5 - G5 B5 D6 -',
    'E6 - C6 - A5 C6 E6 -',
    'A5 - E5 - C5 E5 A5 -',
    'A5 C6 F6 - E6 D6 C6 -',
    'B5 D6 G6 - F6 E6 D6 -',
    'E6 - D6 C6 G5 - E5 -',
    'D6 B5 G#5 - E5 - - .',
  ];

  const leadEvents = eventsFromBars(leadBars);

  // Основной тембр: мягкий pulse 25% с лёгким вибрато и затуханием.
  addEvents(ctx.buf, ctx, leadEvents, {
    wave: 'square',
    duty: 0.25,
    vol: 0.34,
    attack: 0.004,
    decay: 0.11,
    sustain: 0.55,
    release: 0.025,
    gate: 0.9,
    vibrato: 0.0035,
    vibratoRate: 5.2,
    vibratoDelay: 0.18,
  }, {
    echo: {
      beats: 1.5,
      gain: 0.32,
      opts: {
        wave: 'square',
        duty: 0.125,
        vol: 0.34,
        attack: 0.005,
        decay: 0.09,
        sustain: 0.35,
        release: 0.03,
        gate: 0.7,
      },
    },
  });

  // Тёплый треугольный дублёр мелодии на октаву ниже — придаёт глубину.
  addEvents(ctx.buf, ctx, leadEvents, {
    wave: 'triangle',
    vol: 0.11,
    attack: 0.008,
    decay: 0.2,
    sustain: 0.5,
    release: 0.04,
    gate: 0.92,
  });

  addArpeggios(ctx.buf, ctx, chords, CHORDS, ARP_PATTERN, {
    wave: 'square',
    duty: 0.125,
    vol: 0.075,
    attack: 0.002,
    decay: 0.05,
    sustain: 0.22,
    release: 0.018,
  }, 0.68);

  addBass(ctx.buf, ctx, chords, CHORDS, BASS_BOUNCE, {
    wave: 'triangle',
    vol: 0.42,
    attack: 0.004,
    decay: 0.13,
    sustain: 0.52,
    release: 0.03,
  }, 0.88);

  addDrums(ctx.buf, ctx, bars, kit, {
    kickSteps: [0, 8],
    snareSteps: [4, 12],
    hatSteps: [0, 2, 4, 6, 8, 10, 12, 14],
  }, { kick: 0.3, snare: 0.17, hat: 0.05 });

  const loop = finalizeMusic(ctx, { lowpassHz: 8200, peak: 0.86 });
  out.music_menu = writeWav('music_menu.wav', loop);
}

// ---------------------------------------------------------------------------
// Игровая тема: «Коробейники» (русская народная песня, public domain)
// ---------------------------------------------------------------------------

function buildGameTheme(out) {
  const bpm = 144;
  // 24 такта: A A' B B' A A'' — классическая структура напева.
  const chords = [
    'Am', 'Am', 'E7', 'Am',
    'Dm', 'Am', 'E7', 'Am',
    'Am', 'G', 'Am', 'E7',
    'Am', 'G', 'Am', 'E7',
    'Am', 'Am', 'E7', 'Am',
    'Dm', 'Am', 'E7', 'Am',
  ];
  const bars = chords.length;
  const ctx = createCtx(bpm, bars * 4, 4);
  const kit = makeDrumKit();

  // Нота + длительность в долях (1 = четверть, 0.5 = восьмая).
  const melody = [
    // A (такты 1–4)
    ['E5', 1], ['B4', 0.5], ['C5', 0.5], ['D5', 1], ['C5', 0.5], ['B4', 0.5],
    ['A4', 1], ['A4', 0.5], ['C5', 0.5], ['E5', 1], ['D5', 0.5], ['C5', 0.5],
    ['B4', 1.5], ['C5', 0.5], ['D5', 1], ['E5', 1],
    ['C5', 1], ['A4', 1], ['A4', 1], ['REST', 1],
    // A' (такты 5–8)
    ['REST', 0.5], ['D5', 1], ['F5', 0.5], ['A5', 1], ['G5', 0.5], ['F5', 0.5],
    ['E5', 1.5], ['C5', 0.5], ['E5', 1], ['D5', 0.5], ['C5', 0.5],
    ['B4', 1], ['B4', 0.5], ['C5', 0.5], ['D5', 1], ['E5', 1],
    ['C5', 1], ['A4', 1], ['A4', 1], ['REST', 1],
    // B (такты 9–12)
    ['E5', 2], ['C5', 2],
    ['D5', 2], ['B4', 2],
    ['C5', 2], ['A4', 2],
    ['B4', 4],
    // B' (такты 13–16)
    ['E5', 2], ['C5', 2],
    ['D5', 2], ['B4', 2],
    ['C5', 1], ['E5', 1], ['A5', 2],
    ['G#5', 4],
    // A (такты 17–20)
    ['E5', 1], ['B4', 0.5], ['C5', 0.5], ['D5', 1], ['C5', 0.5], ['B4', 0.5],
    ['A4', 1], ['A4', 0.5], ['C5', 0.5], ['E5', 1], ['D5', 0.5], ['C5', 0.5],
    ['B4', 1.5], ['C5', 0.5], ['D5', 1], ['E5', 1],
    ['C5', 1], ['A4', 1], ['A4', 1], ['REST', 1],
    // A'' (такты 21–24) — с паузами-«подхватами»
    ['REST', 0.5], ['D5', 1], ['F5', 0.5], ['A5', 1], ['G5', 0.5], ['F5', 0.5],
    ['REST', 0.5], ['E5', 1], ['C5', 0.5], ['E5', 1], ['D5', 0.5], ['C5', 0.5],
    ['REST', 0.5], ['B4', 1], ['C5', 0.5], ['D5', 1], ['E5', 1],
    ['REST', 0.5], ['C5', 1], ['A4', 0.5], ['A4', 1], ['REST', 1],
  ];

  const leadEvents = [];
  let beat = 0;
  for (const [note, durBeats] of melody) {
    if (note !== 'REST') leadEvents.push({ beat, durBeats, note });
    beat += durBeats;
  }
  if (Math.abs(beat - bars * 4) > 1e-6) {
    throw new Error(`Мелодия Коробейников: ${beat} долей вместо ${bars * 4}`);
  }

  addEvents(ctx.buf, ctx, leadEvents, {
    wave: 'square',
    duty: 0.25,
    vol: 0.4,
    attack: 0.002,
    decay: 0.085,
    sustain: 0.58,
    release: 0.02,
    gate: 0.88,
    vibrato: 0.0025,
    vibratoRate: 5.8,
    vibratoDelay: 0.22,
  });

  // Тихий дублёр-«второй голос» на октаву ниже в припевах (такты 9–16).
  const bEvents = leadEvents.filter((ev) => ev.beat >= 32 && ev.beat < 64);
  addEvents(ctx.buf, ctx, bEvents, {
    wave: 'triangle',
    vol: 0.16,
    attack: 0.004,
    decay: 0.15,
    sustain: 0.5,
    release: 0.03,
    gate: 0.92,
  });

  addArpeggios(ctx.buf, ctx, chords, CHORDS, ARP_PATTERN, {
    wave: 'square',
    duty: 0.125,
    vol: 0.068,
    attack: 0.002,
    decay: 0.04,
    sustain: 0.2,
    release: 0.015,
  }, 0.62);

  addBass(ctx.buf, ctx, chords, CHORDS, BASS_BOUNCE, {
    wave: 'triangle',
    vol: 0.44,
    attack: 0.003,
    decay: 0.1,
    sustain: 0.52,
    release: 0.025,
  }, 0.84);

  addDrums(ctx.buf, ctx, bars, kit, {
    kickSteps: [0, 8],
    snareSteps: [4, 12],
    hatSteps: [0, 2, 4, 6, 8, 10, 12, 14],
  }, { kick: 0.3, snare: 0.2, hat: 0.062 });

  const loop = finalizeMusic(ctx, { lowpassHz: 9000, peak: 0.88 });
  out.music_game = writeWav('music_game.wav', loop);
}

// ---------------------------------------------------------------------------
// Звуковые эффекты
// ---------------------------------------------------------------------------

function makeSfx(durationSec) {
  return { buf: new Float32Array(Math.round(durationSec * SR)), durationSec };
}

function finishSfx(sfx, peak = 0.85) {
  removeDc(sfx.buf);
  fadeEdges(sfx.buf, 0.8, 2.5);
  normalize(sfx.buf, peak);
  return sfx.buf;
}

function addNote(sfx, at, note, durBeatsOrSec, opts) {
  // Здесь второй аргумент длительности — просто секунды.
  addTone(sfx.buf, at, Object.assign({ freq: typeof note === 'string' ? noteFreq(note) : note, dur: durBeatsOrSec }, opts));
}

function buildUiSounds(out) {
  {
    const s = makeSfx(0.08);
    addTone(s.buf, 0, { freq: 740, freqTo: 880, slideTime: 0.03, dur: 0.06, wave: 'square', duty: 0.5, vol: 0.3, attack: 0.002, decay: 0.03, sustain: 0.3, release: 0.02 });
    out.ui_move = writeWav('ui_move.wav', finishSfx(s, 0.75));
  }
  {
    const s = makeSfx(0.26);
    ['C6', 'E6', 'G6', 'C7'].forEach((n, i) => addNote(s, i * 0.045, n, 0.075, { wave: 'square', duty: 0.5, vol: 0.3, attack: 0.002, decay: 0.04, sustain: 0.35, release: 0.02 }));
    addNote(s, 0, 'C5', 0.2, { wave: 'triangle', vol: 0.22, attack: 0.003, decay: 0.1, sustain: 0.3, release: 0.03 });
    out.ui_select = writeWav('ui_select.wav', finishSfx(s, 0.8));
  }
  {
    const s = makeSfx(0.2);
    ['E5', 'C5', 'G4'].forEach((n, i) => addNote(s, i * 0.05, n, 0.075, { wave: 'square', duty: 0.25, vol: 0.3, attack: 0.002, decay: 0.04, sustain: 0.35, release: 0.02 }));
    out.ui_back = writeWav('ui_back.wav', finishSfx(s, 0.78));
  }
  {
    const s = makeSfx(0.24);
    addNote(s, 0, 'G5', 0.1, { wave: 'square', duty: 0.25, vol: 0.32, attack: 0.003, decay: 0.05, sustain: 0.4, release: 0.025 });
    addNote(s, 0.085, 'D5', 0.13, { wave: 'square', duty: 0.25, vol: 0.32, attack: 0.003, decay: 0.06, sustain: 0.4, release: 0.03, freqTo: noteFreq('D5') * 0.97 });
    out.ui_pause = writeWav('ui_pause.wav', finishSfx(s, 0.8));
  }
  {
    const s = makeSfx(0.24);
    addNote(s, 0, 'D5', 0.1, { wave: 'square', duty: 0.25, vol: 0.32, attack: 0.003, decay: 0.05, sustain: 0.4, release: 0.025 });
    addNote(s, 0.085, 'G5', 0.13, { wave: 'square', duty: 0.25, vol: 0.32, attack: 0.003, decay: 0.06, sustain: 0.4, release: 0.03 });
    out.ui_unpause = writeWav('ui_unpause.wav', finishSfx(s, 0.8));
  }
}

function buildSpawnSounds(out) {
  // I — голубой, «ледяные» восходящие искры.
  {
    const s = makeSfx(0.34);
    ['C6', 'E6', 'G6', 'C7'].forEach((n, i) => addNote(s, i * 0.04, n, i === 3 ? 0.14 : 0.07, { wave: 'square', duty: 0.125, vol: 0.36, attack: 0.002, decay: 0.05, sustain: 0.35, release: 0.025 }));
    addNote(s, 0, 'C5', 0.2, { wave: 'triangle', vol: 0.22, attack: 0.003, decay: 0.08, sustain: 0.35, release: 0.03 });
    addTone(s.buf, 0.12, renderNoise({ dur: 0.12, vol: 0.09, decay: 0.04, highpass: true, seed: 41 }));
    out['spawn_I'] = writeWav('spawn_I.wav', finishSfx(s, 0.84));
  }
  // O — жёлтый, круглый «бвонг» с лёгким покачиванием.
  {
    const s = makeSfx(0.3);
    addNote(s, 0, 'E5', 0.085, { wave: 'triangle', vol: 0.42, attack: 0.004, decay: 0.06, sustain: 0.55, release: 0.03, vibrato: 0.012, vibratoRate: 16 });
    addNote(s, 0.065, 'B5', 0.18, { wave: 'triangle', vol: 0.42, attack: 0.004, decay: 0.1, sustain: 0.5, release: 0.05, vibrato: 0.018, vibratoRate: 18, vibratoDelay: 0.02 });
    addNote(s, 0.065, 'G5', 0.16, { wave: 'square', duty: 0.5, vol: 0.14, attack: 0.004, decay: 0.06, sustain: 0.3, release: 0.03 });
    addTone(s.buf, 0, { freq: 330, freqTo: 392, dur: 0.08, wave: 'sine', vol: 0.2, attack: 0.003, decay: 0.05, sustain: 0.3, release: 0.03 });
    out['spawn_O'] = writeWav('spawn_O.wav', finishSfx(s, 0.84));
  }
  // T — фиолетовый, загадочное триольное восхождение.
  {
    const s = makeSfx(0.3);
    ['A4', 'E5', 'A5'].forEach((n, i) => addNote(s, i * 0.05, n, i === 2 ? 0.13 : 0.065, { wave: 'square', duty: 0.25, vol: 0.34, attack: 0.003, decay: 0.05, sustain: 0.4, release: 0.025, vibrato: i === 2 ? 0.01 : 0, vibratoRate: 14 }));
    addNote(s, 0, 'A3', 0.2, { wave: 'triangle', vol: 0.25, attack: 0.004, decay: 0.1, sustain: 0.4, release: 0.04 });
    out['spawn_T'] = writeWav('spawn_T.wav', finishSfx(s, 0.84));
  }
  // S — зелёный, юркая «змейка» вверх-вниз.
  {
    const s = makeSfx(0.27);
    const seq = [['D5', 0, 0.052], ['F#5', 0.038, 0.052], ['E5', 0.076, 0.052], ['A5', 0.114, 0.13]];
    seq.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.125, vol: 0.36, attack: 0.002, decay: 0.04, sustain: 0.3, release: 0.02 }));
    addNote(s, 0, 'D4', 0.18, { wave: 'triangle', vol: 0.2, attack: 0.004, decay: 0.09, sustain: 0.35, release: 0.03 });
    out['spawn_S'] = writeWav('spawn_S.wav', finishSfx(s, 0.84));
  }
  // Z — красный, резкий двойной «зззап».
  {
    const s = makeSfx(0.25);
    addTone(s.buf, 0, { freq: noteFreq('A5'), freqTo: noteFreq('E5'), slideTime: 0.06, dur: 0.08, wave: 'square', duty: 0.5, vol: 0.36, attack: 0.001, decay: 0.06, sustain: 0.45, release: 0.015 });
    addTone(s.buf, 0.065, { freq: noteFreq('E5'), freqTo: noteFreq('C5'), slideTime: 0.06, dur: 0.14, wave: 'square', duty: 0.5, vol: 0.36, attack: 0.001, decay: 0.08, sustain: 0.4, release: 0.025 });
    addTone(s.buf, 0, renderNoise({ dur: 0.08, vol: 0.16, decay: 0.022, highpass: true, seed: 29 }));
    addTone(s.buf, 0.065, renderNoise({ dur: 0.11, vol: 0.14, decay: 0.03, highpass: true, seed: 31 }));
    out['spawn_Z'] = writeWav('spawn_Z.wav', finishSfx(s, 0.84));
  }
  // J — синий, глубокий старт и светлое завершение.
  {
    const s = makeSfx(0.32);
    ['G4', 'B4', 'D5', 'G5'].forEach((n, i) => {
      const last = i === 3;
      addNote(s, i * 0.04, n, last ? 0.15 : 0.075, { wave: 'square', duty: 0.5, vol: 0.24, attack: 0.003, decay: 0.05, sustain: 0.4, release: 0.025, vibrato: last ? 0.01 : 0, vibratoRate: 6 });
      addNote(s, i * 0.04, n, last ? 0.15 : 0.075, { wave: 'triangle', vol: 0.28, attack: 0.003, decay: 0.07, sustain: 0.5, release: 0.03 });
    });
    out['spawn_J'] = writeWav('spawn_J.wav', finishSfx(s, 0.84));
  }
  // L — оранжевый, яркая короткая фанфара.
  {
    const s = makeSfx(0.3);
    ['E5', 'G#5', 'B5', 'E6'].forEach((n, i) => addNote(s, i * 0.037, n, i === 3 ? 0.15 : 0.068, { wave: 'square', duty: 0.5, vol: 0.34, attack: 0.002, decay: 0.045, sustain: 0.42, release: 0.022 }));
    addNote(s, 0, 'E4', 0.18, { wave: 'triangle', vol: 0.25, attack: 0.003, decay: 0.09, sustain: 0.45, release: 0.03 });
    out['spawn_L'] = writeWav('spawn_L.wav', finishSfx(s, 0.84));
  }
}

function buildGameplaySounds(out) {
  // Мягкий тик падения на клетку вниз.
  {
    const s = makeSfx(0.07);
    addTone(s.buf, 0, { freq: 190, freqTo: 118, slideTime: 0.035, dur: 0.055, wave: 'triangle', vol: 0.5, attack: 0.001, decay: 0.025, sustain: 0.1, release: 0.02 });
    addTone(s.buf, 0, renderNoise({ dur: 0.02, vol: 0.12, decay: 0.005, lowpass: 2500, seed: 5 }));
    out.drop = writeWav('drop.wav', finishSfx(s, 0.8));
  }
  // Жёсткий сброс: нисходящий свист и удар.
  {
    const s = makeSfx(0.32);
    addTone(s.buf, 0, { freq: 760, freqTo: 130, slideTime: 0.1, dur: 0.12, wave: 'square', duty: 0.25, vol: 0.28, attack: 0.002, decay: 0.08, sustain: 0.35, release: 0.02 });
    addTone(s.buf, 0, { freq: 500, freqTo: 110, slideTime: 0.1, dur: 0.12, wave: 'triangle', vol: 0.3, attack: 0.002, decay: 0.08, sustain: 0.35, release: 0.02 });
    addTone(s.buf, 0.085, { freq: 150, freqTo: 46, slideTime: 0.08, dur: 0.19, wave: 'sine', vol: 0.75, attack: 0.001, decay: 0.07, sustain: 0.0, release: 0.03 });
    addTone(s.buf, 0.085, renderNoise({ dur: 0.12, vol: 0.32, decay: 0.035, lowpass: 3800, seed: 13 }));
    addTone(s.buf, 0.17, renderNoise({ dur: 0.08, vol: 0.1, decay: 0.025, highpass: true, seed: 17 }));
    out.harddrop = writeWav('harddrop.wav', finishSfx(s, 0.86));
  }
  // Установка (фиксация) фигуры: сочный низкий «тук» с пластичным щелчком.
  {
    const s = makeSfx(0.24);
    addTone(s.buf, 0, { freq: 360, freqTo: 210, slideTime: 0.035, dur: 0.055, wave: 'triangle', vol: 0.36, attack: 0.001, decay: 0.025, sustain: 0.1, release: 0.02 });
    addTone(s.buf, 0.012, { freq: 158, freqTo: 50, slideTime: 0.09, dur: 0.19, wave: 'sine', vol: 0.8, attack: 0.001, decay: 0.065, sustain: 0.0, release: 0.04 });
    addTone(s.buf, 0.012, { freq: 82, dur: 0.08, wave: 'square', duty: 0.5, vol: 0.14, attack: 0.001, decay: 0.04, sustain: 0.2, release: 0.02 });
    addTone(s.buf, 0.012, renderNoise({ dur: 0.06, vol: 0.24, decay: 0.018, lowpass: 2500, seed: 23 }));
    out.lock = writeWav('lock.wav', finishSfx(s, 0.86));
  }
  // Вращение и сдвиг.
  {
    const s = makeSfx(0.08);
    addTone(s.buf, 0, { freq: 700, freqTo: 930, slideTime: 0.035, dur: 0.06, wave: 'square', duty: 0.25, vol: 0.32, attack: 0.002, decay: 0.03, sustain: 0.3, release: 0.02 });
    addTone(s.buf, 0, { freq: 350, freqTo: 465, slideTime: 0.035, dur: 0.055, wave: 'triangle', vol: 0.2, attack: 0.002, decay: 0.03, sustain: 0.25, release: 0.02 });
    out.rotate = writeWav('rotate.wav', finishSfx(s, 0.78));
  }
  {
    const s = makeSfx(0.045);
    addTone(s.buf, 0, { freq: 270, freqTo: 230, slideTime: 0.025, dur: 0.035, wave: 'triangle', vol: 0.45, attack: 0.001, decay: 0.02, sustain: 0.15, release: 0.012 });
    addTone(s.buf, 0, renderNoise({ dur: 0.02, vol: 0.08, decay: 0.005, lowpass: 1800, seed: 37 }));
    out.move = writeWav('move.wav', finishSfx(s, 0.7));
  }
}

function buildLineAndResultSounds(out) {
  // Очистка линий: 1 / 2 / 3 / 4 (ТЕТРИС).
  {
    const s = makeSfx(0.42);
    const notes = [['G5', 0, 0.085], ['C6', 0.06, 0.085], ['E6', 0.12, 0.2]];
    notes.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.25, vol: 0.36, attack: 0.002, decay: 0.06, sustain: 0.45, release: 0.03, vibrato: 0.004, vibratoRate: 10 }));
    addNote(s, 0, 'C5', 0.3, { wave: 'triangle', vol: 0.28, attack: 0.003, decay: 0.14, sustain: 0.4, release: 0.04 });
    out.line1 = writeWav('line1.wav', finishSfx(s, 0.85));
  }
  {
    const s = makeSfx(0.5);
    const notes = [['E5', 0, 0.08], ['G5', 0.055, 0.08], ['C6', 0.11, 0.08], ['E6', 0.165, 0.24]];
    notes.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.25, vol: 0.36, attack: 0.002, decay: 0.06, sustain: 0.45, release: 0.03, vibrato: 0.004, vibratoRate: 10 }));
    addNote(s, 0, 'C5', 0.36, { wave: 'triangle', vol: 0.3, attack: 0.003, decay: 0.16, sustain: 0.4, release: 0.04 });
    addNote(s, 0.11, 'G5', 0.25, { wave: 'triangle', vol: 0.18, attack: 0.003, decay: 0.12, sustain: 0.3, release: 0.03 });
    out.line2 = writeWav('line2.wav', finishSfx(s, 0.87));
  }
  {
    const s = makeSfx(0.62);
    const notes = [['C5', 0, 0.075], ['E5', 0.05, 0.075], ['G5', 0.1, 0.075], ['C6', 0.15, 0.075], ['E6', 0.2, 0.075], ['G6', 0.25, 0.28]];
    notes.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.25, vol: 0.36, attack: 0.002, decay: 0.06, sustain: 0.45, release: 0.03, vibrato: 0.004, vibratoRate: 10 }));
    addNote(s, 0, 'C5', 0.42, { wave: 'triangle', vol: 0.3, attack: 0.003, decay: 0.18, sustain: 0.4, release: 0.04 });
    addTone(s.buf, 0.25, renderNoise({ dur: 0.16, vol: 0.1, decay: 0.05, highpass: true, seed: 43 }));
    out.line3 = writeWav('line3.wav', finishSfx(s, 0.88));
  }
  {
    const s = makeSfx(0.95);
    const run = [['C5', 0, 0.08], ['E5', 0.055, 0.08], ['G5', 0.11, 0.08], ['C6', 0.165, 0.08], ['E6', 0.22, 0.08]];
    run.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.5, vol: 0.32, attack: 0.002, decay: 0.05, sustain: 0.45, release: 0.02 }));
    // Финальный аккорд ТЕТРИСА.
    ['C6', 'E6', 'G6', 'C7'].forEach((n, i) => addNote(s, 0.28, n, 0.62, { wave: 'square', duty: i % 2 === 0 ? 0.25 : 0.125, vol: 0.22, attack: 0.004, decay: 0.2, sustain: 0.55, release: 0.08, vibrato: 0.005, vibratoRate: 6.5, vibratoDelay: 0.1 }));
    addNote(s, 0.28, 'C4', 0.62, { wave: 'triangle', vol: 0.32, attack: 0.004, decay: 0.22, sustain: 0.5, release: 0.08 });
    addNote(s, 0.28, 'G4', 0.55, { wave: 'triangle', vol: 0.22, attack: 0.004, decay: 0.2, sustain: 0.45, release: 0.08 });
    addTone(s.buf, 0.28, renderNoise({ dur: 0.35, vol: 0.12, decay: 0.11, highpass: true, seed: 47 }));
    addTone(s.buf, 0.28, renderNoise({ dur: 0.09, vol: 0.25, decay: 0.025, highpass: true, seed: 53 }));
    out.line4 = writeWav('line4.wav', finishSfx(s, 0.9));
  }
  // Новый уровень.
  {
    const s = makeSfx(0.75);
    ['C5', 'E5', 'G5', 'C6', 'E6', 'G6', 'C7'].forEach((n, i) => addNote(s, i * 0.052, n, i === 6 ? 0.22 : 0.075, { wave: 'square', duty: 0.25, vol: 0.34, attack: 0.002, decay: 0.055, sustain: 0.45, release: 0.03, vibrato: i === 6 ? 0.006 : 0, vibratoRate: 8 }));
    addNote(s, 0, 'C4', 0.48, { wave: 'triangle', vol: 0.32, attack: 0.004, decay: 0.2, sustain: 0.45, release: 0.06 });
    addNote(s, 0.31, 'G5', 0.3, { wave: 'triangle', vol: 0.2, attack: 0.004, decay: 0.15, sustain: 0.35, release: 0.05 });
    out.levelup = writeWav('levelup.wav', finishSfx(s, 0.88));
  }
  // Победа в классическом режиме.
  {
    const s = makeSfx(2.25);
    const melody = [['C5', 0, 0.13], ['E5', 0.12, 0.13], ['G5', 0.24, 0.13], ['C6', 0.36, 0.27], ['G5', 0.65, 0.12], ['C6', 0.77, 0.12], ['E6', 0.89, 0.12], ['G6', 1.01, 0.15]];
    melody.forEach(([n, at, dur]) => addNote(s, at, n, dur, { wave: 'square', duty: 0.25, vol: 0.34, attack: 0.002, decay: 0.07, sustain: 0.5, release: 0.025 }));
    ['C6', 'E6', 'G6', 'C7'].forEach((n, i) => addNote(s, 1.18, n, 1.0, { wave: 'square', duty: i % 2 === 0 ? 0.25 : 0.125, vol: 0.21, attack: 0.004, decay: 0.3, sustain: 0.55, release: 0.12, vibrato: 0.005, vibratoRate: 6.2, vibratoDelay: 0.15 }));
    addNote(s, 1.18, 'C5', 1.0, { wave: 'triangle', vol: 0.3, attack: 0.004, decay: 0.3, sustain: 0.5, release: 0.1 });
    addNote(s, 1.18, 'G5', 1.0, { wave: 'triangle', vol: 0.22, attack: 0.004, decay: 0.3, sustain: 0.5, release: 0.1 });
    // Барабанная дробь перед финальным аккордом.
    for (let i = 0; i < 9; i += 1) {
      addTone(s.buf, 0.72 + i * 0.05, renderNoise({ dur: 0.07, vol: 0.1 + i * 0.018, decay: 0.018, highpass: true, seed: 60 + i }));
    }
    addTone(s.buf, 1.17, renderNoise({ dur: 0.5, vol: 0.14, decay: 0.16, highpass: true, seed: 77 }));
    out.victory = writeWav('victory.wav', finishSfx(s, 0.9));
  }
  // Поражение.
  {
    const s = makeSfx(2.1);
    const notes = [['E5', 0, 0.18], ['C5', 0.19, 0.18], ['A4', 0.38, 0.18], ['G4', 0.57, 0.18], ['E4', 0.76, 0.24], ['C4', 1.02, 0.24], ['A3', 1.28, 0.7]];
    notes.forEach(([n, at, dur], i) => addNote(s, at, n, dur, { wave: 'square', duty: i === notes.length - 1 ? 0.5 : 0.25, vol: 0.34, attack: 0.004, decay: 0.08, sustain: 0.5, release: 0.04, vibrato: i === notes.length - 1 ? 0.012 : 0.004, vibratoRate: 5.5, vibratoDelay: 0.15 }));
    addNote(s, 1.28, 'A2', 0.7, { wave: 'triangle', vol: 0.36, attack: 0.005, decay: 0.25, sustain: 0.5, release: 0.1 });
    addNote(s, 1.28, 'E3', 0.7, { wave: 'triangle', vol: 0.22, attack: 0.005, decay: 0.25, sustain: 0.45, release: 0.1 });
    addNote(s, 0, 'A2', 0.25, { wave: 'triangle', vol: 0.25, attack: 0.004, decay: 0.1, sustain: 0.35, release: 0.04 });
    out.gameover = writeWav('gameover.wav', finishSfx(s, 0.88));
  }
  // Новый рекорд в бесконечном режиме / отдельная искра.
  {
    const s = makeSfx(0.7);
    ['C6', 'E6', 'G6', 'C7', 'E7', 'G7'].forEach((n, i) => addNote(s, i * 0.055, n, i === 5 ? 0.25 : 0.075, { wave: 'square', duty: 0.125, vol: 0.3, attack: 0.002, decay: 0.05, sustain: 0.35, release: 0.03 }));
    addNote(s, 0, 'C5', 0.42, { wave: 'triangle', vol: 0.25, attack: 0.004, decay: 0.18, sustain: 0.4, release: 0.05 });
    for (const [i, at] of [0.02, 0.1, 0.2, 0.33, 0.42, 0.5].entries()) {
      addTone(s.buf, at, renderNoise({ dur: 0.09, vol: 0.08, decay: 0.025, highpass: true, seed: 90 + i * 3 }));
    }
    out.newrecord = writeWav('newrecord.wav', finishSfx(s, 0.86));
  }
  // Обратный отсчёт.
  {
    const s = makeSfx(0.16);
    addTone(s.buf, 0, { freq: noteFreq('C5'), dur: 0.13, wave: 'square', duty: 0.5, vol: 0.3, attack: 0.002, decay: 0.06, sustain: 0.4, release: 0.04 });
    addTone(s.buf, 0, { freq: noteFreq('C4'), dur: 0.13, wave: 'triangle', vol: 0.28, attack: 0.002, decay: 0.07, sustain: 0.45, release: 0.04 });
    out.countdown = writeWav('countdown.wav', finishSfx(s, 0.8));
  }
  {
    const s = makeSfx(0.42);
    ['C5', 'E5', 'G5', 'C6'].forEach((n, i) => addNote(s, i * 0.032, n, i === 3 ? 0.25 : 0.06, { wave: 'square', duty: 0.25, vol: 0.34, attack: 0.002, decay: 0.05, sustain: 0.45, release: 0.03 }));
    addNote(s, 0.096, 'C6', 0.28, { wave: 'triangle', vol: 0.24, attack: 0.003, decay: 0.12, sustain: 0.45, release: 0.05 });
    addNote(s, 0.096, 'G5', 0.26, { wave: 'triangle', vol: 0.2, attack: 0.003, decay: 0.12, sustain: 0.4, release: 0.05 });
    out.go = writeWav('go.wav', finishSfx(s, 0.86));
  }
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const startedAt = Date.now();

  // Удаляем прежние WAV, чтобы не оставались устаревшие файлы.
  for (const file of fs.readdirSync(OUT_DIR)) {
    if (file.endsWith('.wav')) fs.unlinkSync(path.join(OUT_DIR, file));
  }

  const generated = {};
  buildMenuTheme(generated);
  buildGameTheme(generated);
  buildSpawnSounds(generated);
  buildUiSounds(generated);
  buildGameplaySounds(generated);
  buildLineAndResultSounds(generated);

  const names = Object.keys(generated).sort();
  console.log(`Сгенерировано ${names.length} WAV-файлов в assets/audio за ${Date.now() - startedAt} мс:`);
  for (const name of names) {
    const info = generated[name];
    console.log(`  ${name}.wav`.padEnd(28) + `${info.seconds.toFixed(2)} с`.padStart(8));
  }
}

if (require.main === module) main();

module.exports = { SR, noteFreq };
