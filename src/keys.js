'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

/**
 * Клиент KeyHost.exe: сообщает об отпускании стрелок ←/→ (left_up/right_up),
 * чтобы приложение могло точно останавливать автоповтор при удержании.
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
      const child = spawn(this.exePath, [], {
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
      const parts = line.split(' ');
      if (parts.length === 2 && (parts[0] === 'left' || parts[0] === 'right')) {
        const side = parts[0];
        if (parts[1] === '0') this.emit(`${side}_up`);
        else if (parts[1] === '1') this.emit(`${side}_down`);
      }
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

module.exports = { KeyState };
