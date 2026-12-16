'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MUSIC_GAIN = 0.5;

/**
 * Клиент AudioHost.exe. Если exe или аудиоустройство недоступны, игра
 * продолжает работать без звука: все методы становятся безвредными no-op.
 */
class AudioClient {
  constructor(rootDirOrResources) {
    if (rootDirOrResources && typeof rootDirOrResources === 'object') {
      this.exePath = rootDirOrResources.audioHostPath;
      this.audioDir = rootDirOrResources.audioDir;
    } else {
      this.exePath = path.join(rootDirOrResources, 'bin', 'AudioHost.exe');
      this.audioDir = path.join(rootDirOrResources, 'assets', 'audio');
    }
    this.proc = null;
    this.musicKey = null;
    this.musicGain = -1;
    this.lastSfxAt = new Map();
    this.started = false;

    if (process.platform !== 'win32') return;
    if (!this.exePath || !this.audioDir) return;
    if (!fs.existsSync(this.exePath) || !fs.existsSync(this.audioDir)) return;

    try {
      const child = spawn(this.exePath, [this.audioDir], {
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
      });
      this.proc = child;
      this.started = true;
      child.on('error', () => {
        if (this.proc === child) this.proc = null;
      });
      child.on('exit', () => {
        if (this.proc === child) this.proc = null;
      });
      if (child.stdin) {
        child.stdin.on('error', () => {
          if (this.proc === child) this.proc = null;
        });
      }
      if (child.stderr) {
        if (process.env.TETRIS_AUDIO_DEBUG) {
          child.stderr.on('data', (chunk) => process.stderr.write(`[audio] ${chunk}`));
        } else {
          child.stderr.resume();
        }
      }
    } catch (error) {
      this.proc = null;
    }
  }

  get available() {
    return Boolean(this.proc && this.proc.stdin && this.proc.stdin.writable);
  }

  send(line) {
    if (!this.available) return;
    try {
      this.proc.stdin.write(`${line}\n`);
    } catch (error) {
      // AudioHost завершился — звук просто отключается.
    }
  }

  setMusic(key, gain) {
    const nextKey = key || null;
    const nextGain = nextKey ? Math.max(0, Math.min(1, gain)) : 0;

    if (nextKey === null) {
      if (this.musicKey === null) return;
      this.musicKey = null;
      this.musicGain = 0;
      this.send('music none 0');
      return;
    }

    if (this.musicKey === nextKey && Math.abs(this.musicGain - nextGain) < 0.004) return;
    this.musicKey = nextKey;
    this.musicGain = nextGain;
    this.send(`music ${nextKey} ${nextGain.toFixed(3)}`);
  }

  /** Применяет настройки пользователя к текущему треку. duck приглушает музыку на паузе. */
  applyMusic(settings, trackKey, duck = 1) {
    if (!settings.music) {
      this.setMusic(null, 0);
      return;
    }
    const gain = MUSIC_GAIN * (settings.volume / 100) * duck;
    this.setMusic(trackKey, gain);
  }

  sfx(name, gain = 1, minIntervalMs = 0) {
    if (!this.available) return;
    const now = performance.now();
    if (minIntervalMs > 0) {
      const last = this.lastSfxAt.get(name) || 0;
      if (now - last < minIntervalMs) return;
      this.lastSfxAt.set(name, now);
    }
    const clamped = Math.max(0, Math.min(1, gain));
    this.send(`sfx ${name} ${clamped.toFixed(3)}`);
  }

  dispose() {
    const child = this.proc;
    this.proc = null;
    this.musicKey = null;
    this.musicGain = -1;
    if (!child) return;
    try {
      if (child.stdin && child.stdin.writable) {
        child.stdin.write('quit\n');
        child.stdin.end();
      }
    } catch (error) {
      // ignore
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (error) {
        // ignore
      }
    }, 400);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

module.exports = { AudioClient, MUSIC_GAIN };
