import { spawn } from 'node:child_process';
import { access, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./capture-window.ps1', import.meta.url));
const WGC_SCRIPT = fileURLToPath(new URL('./wgc_capture.py', import.meta.url));

function runToFiles(command, args, { timeoutMs = 25_000 } = {}) {
  return mkdtemp(join(tmpdir(), 'coplay-shot-')).then(async dir => {
    const stdoutFile = join(dir, 'stdout.txt');
    const stderrFile = join(dir, 'stderr.txt');
    const [outFd, errFd] = await Promise.all([
      open(stdoutFile, 'w'),
      open(stderrFile, 'w'),
    ]);
    let child;
    try {
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', outFd.fd, errFd.fd],
      });
      child.on('error', () => {});
      const code = await new Promise(resolve => {
        const timer = setTimeout(() => {
          try { child.kill(); } catch {}
          resolve(-1);
        }, timeoutMs);
        child.once('close', value => { clearTimeout(timer); resolve(value); });
        child.once('error', () => { clearTimeout(timer); resolve(-2); });
      });
      return { dir, stdoutFile, stderrFile, code };
    } finally {
      await Promise.all([outFd.close(), errFd.close()]);
    }
  });
}

async function available(command) {
  try {
    if (command.includes('\\') || command.includes('/')) await access(command);
    return true;
  } catch { return false; }
}

async function findPython() {
  const dshBundled = join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
  for (const candidate of [process.env.COPLAY_OG_PYTHON, process.env.COPLAY_PYTHON, dshBundled].filter(Boolean)) {
    if (await available(candidate)) return candidate;
  }
  return null;
}

async function captureWithWgc(pattern) {
  const python = await findPython();
  if (!python) return null;
  const dir = await mkdtemp(join(tmpdir(), 'coplay-wgc-'));
  const out = join(dir, 'shot.png');
  const metaPath = join(dir, 'meta.json');
  try {
    const run = await runToFiles(python, [WGC_SCRIPT, String(pattern), out, metaPath], { timeoutMs: 30_000 });
    const stdout = await readFile(run.stdoutFile, 'utf8');
    const stderr = await readFile(run.stderrFile, 'utf8');
    let meta = null;
    try { meta = JSON.parse(await readFile(metaPath, 'utf8')); } catch {}
    if (!meta?.ok) return null;
    const data = await readFile(out);
    if (!data.length) return null;
    return {
      data,
      mimeType: 'image/png',
      meta: { ok: true, title: pattern, width: meta.width, height: meta.height, method: 'windows-graphics-capture' },
    };
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function captureGameWindow({ pattern = '', processId = 0 } = {}) {
  if (process.platform !== 'win32') throw new Error('自动截图目前只支持 Windows。');
  if (pattern) {
    // First choice: capture that window directly, even if another window is
    // covering it. Works for normal windows and many borderless-fullscreen
    // games; protected or exclusive-fullscreen surfaces may refuse it.
    const wgc = await captureWithWgc(pattern);
    if (wgc) return wgc;
  }
  // Fallback: old visible-window capture. It refuses to copy the desktop if
  // the target window is covered, so it can never return the chat window.
  const out = join(tmpdir(), `coplay-game-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
    '-Out', out,
  ];
  if (pattern) args.push('-Pattern', String(pattern));
  if (Number(processId) > 0) args.push('-TargetProcessId', String(processId));
  const command = process.env.COPLAY_OG_POWERSHELL || 'powershell.exe';
  const run = await runToFiles(command, args);
  try {
    const stdout = await readFile(run.stdoutFile, 'utf8');
    const stderr = await readFile(run.stderrFile, 'utf8');
    if (run.code !== 0) {
      const message = (stderr || stdout).trim().split(/\r?\n/).filter(Boolean).pop() || '截图脚本没有正常结束';
      throw new Error(message.slice(0, 300));
    }
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '';
    let meta;
    try { meta = JSON.parse(line); } catch { throw new Error('截图脚本没有返回可读的结果'); }
    let data;
    try { data = await readFile(meta.file || out); }
    catch { throw new Error('截图脚本说截好了，但没有找到图片文件'); }
    if (!data.length) throw new Error('截图文件是空的');
    return { data, mimeType: 'image/png', meta };
  } finally {
    await rm(run.dir, { recursive: true, force: true }).catch(() => {});
    await rm(out, { force: true }).catch(() => {});
  }
}
