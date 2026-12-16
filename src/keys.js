'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const TERMINAL_TITLE = 'ТЕТРИС';

/**
 * Клиент KeyHost.exe: сообщает о нажатиях/отпусканиях стрелок ←/→ и о
 * моментах, когда нужно сдвинуть фигуру (первое нажатие + автоповтор).
 * KeyHost сам выдерживает настроенную задержку и частоту повтора.
 * Если exe недоступен (не Windows или файла нет), события просто не приходят.
 */
class KeyState extends EventEmitter {
  constructor(rootDirOrResources) {
    super();
    if (rootDirOrResources && typeof rootDirOrResources === 'object') {
      this.exePath = rootDirOrResources.keyHostPath;
    } else {
      this.exePath = path.join(rootDirOrResources, 'bin', 'KeyHost.exe');
    }
    this.proc = null;
    this.buffer = '';
    this.started = false;

    if (process.platform !== 'win32') return;
    if (!this.exePath || !fs.existsSync(this.exePath)) return;

    try {
      const child = spawn(this.exePath, [TERMINAL_TITLE], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      this.proc = child;
      this.started = true;
      if (child.stdin) {
        child.stdin.on('error', () => {});
      }
      if (child.stdout) {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => this.onData(chunk));
      }
      child.on('error', () => this.onProcGone(child));
      child.on('exit', () => this.onProcGone(child));
    } catch (error) {
      this.proc = null;
    }
  }

  get available() {
    return Boolean(this.proc);
  }

  setRepeatDelay(ms) {
    if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) return;
    const value = Math.max(0, Math.min(10000, Math.round(Number(ms) || 0)));
    try {
      this.proc.stdin.write(`delay ${value}\n`);
    } catch (error) {
      // ignore
    }
  }

  onProcGone(child) {
    if (this.proc !== child) return;
    this.proc = null;
    this.emit('unavailable');
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.emit(line);
      idx = this.buffer.indexOf('\n');
    }
  }

  dispose() {
    const child = this.proc;
    this.proc = null;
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
    }, 300);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

module.exports = { KeyState, TERMINAL_TITLE };
