// Install the read-only Coplay OG probe for PUKEY GODDESS SHOT TRICK.
// Usage:
//   node tools/install-pukey.mjs install --game <game dir> --ue4ss-zip <official UE4SS_v4.0.0.zip>
// The script only adds UE4SS (if absent), our own mod folder, and an entry in
// local/state/extra-event-files.json. It does not edit any existing game file.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const STATE_DIR = join(ROOT, 'local', 'state');
const MOD_NAME = 'CoplayOGProbe';
const SOURCE_DIR = join(ROOT, 'adapters', 'pukey-goddess');
const EXPECTED_UE4SS_SHA256 = '251ad0d1381a241750e036f5918cbf2b5d7ec58ebc608cb2dd09d459d0c81e45'; // UE4SS v4.0.0

function usage() {
  console.log('用法：node tools/install-pukey.mjs install --game <酒鬼女神的酒诡 安装目录> --ue4ss-zip <官方 UE4SS v4.0.0 压缩包>');
  console.log('或：  node tools/install-pukey.mjs status --game <安装目录>');
}

function argsOf(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) { out[arg.slice(2)] = argv[i + 1]; i += 1; }
    else out._.push(arg);
  }
  return out;
}

function findWin64(input) {
  if (!input) throw new Error('请提供游戏目录。');
  const p = resolve(input);
  if (!existsSync(p)) throw new Error('找不到这个目录：' + p);
  const candidates = [p, join(p, 'PUKEY_GODDESS_SHOT_TRICK', 'Binaries', 'Win64'), join(p, 'Binaries', 'Win64')];
  for (const c of candidates) {
    if (existsSync(join(c, 'PUKEY_GODDESS_SHOT_TRICK-Win64-Shipping.exe'))) return c;
  }
  throw new Error('没有在这个目录里找到 PUKEY_GODDESS_SHOT_TRICK-Win64-Shipping.exe。');
}

function gameRunning() {
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', "(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'PUKEY_GODDESS' } | Select-Object -ExpandProperty ProcessName)"], { encoding: 'utf8', windowsHide: true });
  return String(out.stdout || '').trim() !== '';
}

async function sha256File(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function install({ game, 'ue4ss-zip': zipArg }) {
  if (!game || !zipArg) { usage(); throw new Error('缺少 --game 或 --ue4ss-zip。'); }
  if (gameRunning()) throw new Error('游戏还在运行。请先正常退出游戏，再安装只读桥。');
  const win64 = findWin64(game);
  const zip = resolve(zipArg);
  const zipHash = await sha256File(zip);
  if (zipHash !== EXPECTED_UE4SS_SHA256) {
    throw new Error('这个 UE4SS 压缩包的校验值不在预期内（需要官方 v4.0.0）。没有复制任何文件。');
  }

  const ue4ssDir = join(win64, 'ue4ss');
  const proxyDll = join(win64, 'dwmapi.dll');
  if (existsSync(proxyDll) && !existsSync(join(ue4ssDir, 'UE4SS.dll'))) {
    throw new Error('游戏目录里已经有一个不是 UE4SS 的 dwmapi.dll。为了不覆盖别的东西，先停在这里。');
  }

  let ue4ssInstalled = false;
  if (!existsSync(join(ue4ssDir, 'UE4SS.dll'))) {
    const temp = await mkdtemp(join(tmpdir(), 'coplay-og-ue4ss-'));
    try {
      const run = spawnSync('tar.exe', ['-xf', zip, '-C', temp], { encoding: 'utf8', windowsHide: true });
      if (run.status !== 0) throw new Error('解压 UE4SS 失败：' + String(run.stderr || '').slice(0, 300));
      await cp(join(temp, 'ue4ss'), ue4ssDir, { recursive: true, errorOnExist: false });
      await cp(join(temp, 'dwmapi.dll'), proxyDll);
      ue4ssInstalled = true;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  const scriptsDir = join(ue4ssDir, 'Mods', MOD_NAME, 'Scripts');
  await mkdir(scriptsDir, { recursive: true });
  await cp(join(SOURCE_DIR, 'lua', 'main.lua'), join(scriptsDir, 'main.lua'));
  await writeFile(join(ue4ssDir, 'Mods', MOD_NAME, 'enabled.txt'), '', 'utf8');

  const eventFile = join(ue4ssDir, 'Mods', MOD_NAME, 'events.jsonl');
  await writeFile(eventFile, '', { encoding: 'utf8', flag: 'a' });
  await mkdir(STATE_DIR, { recursive: true });
  const extraPath = join(STATE_DIR, 'extra-event-files.json');
  let extra = [];
  try {
    const raw = JSON.parse(await readFile(extraPath, 'utf8'));
    if (Array.isArray(raw)) extra = raw.filter(x => typeof x === 'string' && x);
  } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  if (!extra.includes(eventFile)) extra.push(eventFile);
  await writeFile(extraPath, JSON.stringify(extra, null, 2) + '\n', 'utf8');

  const record = {
    gameId: 'pukey-goddess-steam-4150720',
    gameVersionProbed: '1.0.2.3104',
    ue4ss: 'v4.0.0',
    ue4ssZipSha256: zipHash,
    win64,
    modDir: dirname(scriptsDir),
    modName: MOD_NAME,
    eventFile,
    installedAt: new Date().toISOString(),
    ue4ssInstalledByThisRun: ue4ssInstalled,
  };
  await writeFile(join(STATE_DIR, 'pukey-install.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');

  console.log('已安装官方 UE4SS v4.0.0' + (ue4ssInstalled ? '' : '（原本已有，未覆盖）'));
  console.log('只读读取模组：' + MOD_NAME + ' → ' + dirname(scriptsDir));
  console.log('事件文件：' + eventFile);
  console.log('只新增了上面的文件和 local/state 里的本机记录，没有改游戏本体文件或存档。');
  console.log('下一步：启动游戏，再启动 Coplay OG 的电脑窗。');
}

async function status({ game }) {
  const win64 = findWin64(game);
  const ue4ss = existsSync(join(win64, 'ue4ss', 'UE4SS.dll'));
  const mod = existsSync(join(win64, 'ue4ss', 'Mods', MOD_NAME, 'Scripts', 'main.lua'));
  const record = existsSync(join(STATE_DIR, 'pukey-install.json'))
    ? JSON.parse(readFileSync(join(STATE_DIR, 'pukey-install.json'), 'utf8')) : null;
  console.log(JSON.stringify({ win64, ue4ssInstalled: ue4ss, modInstalled: mod, record: record ? { eventFile: record.eventFile, ue4ss: record.ue4ss } : null }, null, 2));
}

const args = argsOf(process.argv.slice(2));
const command = args._[0] || 'status';
try {
  if (command === 'install') await install(args);
  else if (command === 'status') await status(args);
  else { usage(); process.exitCode = 2; }
} catch (error) {
  console.error('没有完成：' + String(error?.message || error));
  process.exitCode = 1;
}
