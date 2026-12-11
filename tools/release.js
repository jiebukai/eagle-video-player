#!/usr/bin/env node
/**
 * tools/release.js —— Eagle 视频播放器插件 一键发版
 *
 * 一次跑完：改版本号 → 自检 → 打包 zip → 算 SHA-256 → commit → tag → push
 *          → 建/复用 GitHub Release → 上传资产 → 回下载校验 SHA-256
 *
 * 零第三方依赖，只用 Node 内置模块（zlib 手写 ZIP、crypto、fetch）。
 *
 * 用法：
 *   node tools/release.js 0.2.1
 *   node tools/release.js 0.2.1 --note "修好了播放列表折叠"
 *   node tools/release.js 0.2.1 --dry-run          # 只本地构建与自检，不碰 git/网络
 *   node tools/release.js 0.2.1 --draft            # 发成草稿 Release，确认后再手动发布
 *   node tools/release.js 0.2.1 --allow-dirty      # 允许工作区有其他未提交改动（会一起提交）
 *   node tools/release.js 0.2.1 --no-push          # 只本地 commit + tag
 *   node tools/release.js 0.2.1 --skip-verify      # 跳过回下载校验（不建议）
 *
 * 认证（按优先级）：
 *   1. 环境变量 GITHUB_TOKEN / GH_TOKEN / GITHUB_PERSONAL_ACCESS_TOKEN
 *   2. Windows 凭据管理器里的 git 凭据：git credential fill（helper=wincred）
 *   3. ~/.git-credentials 里的 https://user:token@github.com 行
 * token 只用于本次 HTTP 请求头，绝不写入文件、绝不进 remote URL、绝不打印。
 *
 * 幂等：中途失败可直接重跑同一版本号 —— 已完成的阶段会自动跳过，
 *       已存在的同名 Release / 资产会被复用或替换。
 *
 * 退出码：0 成功；1 失败（打印失败阶段与续跑提示）。
 */

'use strict';

const fs = require('node:fs');

// 颜色表放在最前面：loadConfig()/die() 可能在任何常量初始化之前就调用它
const USE_COLOR = process.argv.includes('--color') ? true
  : process.argv.includes('--no-color') ? false : Boolean(process.stdout.isTTY);
const C = USE_COLOR
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', c: '\x1b[36m', d: '\x1b[2m', z: '\x1b[0m' }
  : { g: '', r: '', y: '', c: '', d: '', z: '' };


const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const cp = require('node:child_process');

// ────────────────────────────────────────────────────────────
// 常量
// ────────────────────────────────────────────────────────────

// ────────────────────────────────────────────────────────────
// 项目配置
//
// 这个脚本本身是按"Eagle 插件"写的，但配置项都能换。换工作区时二选一：
//   A. 改下面这些常量（最省事）；
//   B. 在工程根目录放一份 release.config.json，用同名字段覆盖（不改脚本本体）。
// 字段含义见 --help 的"换到别的项目"一节。
// ────────────────────────────────────────────────────────────

const ROOT = path.resolve(__dirname, '..');
const API_BASE = 'https://api.github.com';
const UPLOAD_BASE = 'https://uploads.github.com';

/** 内置默认值：Eagle 视频播放器插件 */
const DEFAULTS = {
  /** 附件名与 zip 内顶层目录名（两者同名，插件目录要求如此） */
  packageName: 'eagle-video-player',
  /** Release 正文与横幅的标题 */
  displayName: 'Eagle 视频播放器插件',
  /** 会进 zip 的根级文件（顺序即 zip 内顺序，便于复现） */
  rootFiles: [
    'manifest.json',
    'index.html',
    'logo.png',
    'README.md',
    'DIST-README.md',
    'REPORT.md',
    'POC-CHECKLIST.md',
    'docs-preview-player.png',
    'LICENSE',
  ],
  /** 会整体递归收进 zip 的目录 */
  packDirs: ['src', '_locales', 'tools'],
  /** 明确排除（相对路径，posix 分隔符）。发版脚本自身不进发布包。 */
  exclude: ['tools/release.js'],
  /** 目录名黑名单（出现在路径任一段就跳过） */
  excludeDirs: ['node_modules', '.git', '.github', '.vscode', '.idea', '.dsh-ops'],
  /** 发版前自检脚本；设为空字符串则跳过自检 */
  selfcheck: 'tools/selfcheck.js',
  /** 版本号字段所在文件与字段名 */
  versionFile: 'manifest.json',
  versionField: 'version',
  /**
   * Release 正文模板。可用占位符：
   *   {{name}} {{ver}} {{zipName}} {{size}} {{sha}} {{changes}} {{repoUrl}}
   * 为空则用内置通用模板。
   */
  releaseBody: [
    '',
    '## 安装',
    '',
    '1. 下载本页附件 `eagle-video-player-{{ver}}.zip` 并解压；',
    '2. 把整个 `eagle-video-player` 文件夹放进 %APPDATA% 下的 Eagle/Plugins/ 目录；',
    '3. 重启 Eagle，在素材库里双击任意视频即可。',
    '',
    '> **`_locales` 目录名不能改**，否则插件面板里会显示成 `{{manifest.app.name}}` 这样的占位符。',
    '',
    '',
    '## 键位速查',
    '',
    '| 按键 | 动作 |',
    '| --- | --- |',
    '| `←` / `→` | 后退 / 前进 5 秒（**不再切换文件**） |',
    '| `Shift` + `←` / `→` | 微调 1 秒 |',
    '| `Ctrl` + `←` / `→` | 跳 60 秒 |',
    '| `Space` | 播放 / 暂停 |',
    '| `[` / `]` | 上一个 / 下一个视频 |',
    '| `Tab` | 显示 / 隐藏播放列表 |',
    '| `F` | 全屏 / 退出全屏 |',
    '| `?` | 快捷键帮助 |',
    '',
    '完整键位表：{{repoUrl}}#键位表',
  ].join('\n'),
};

const CONFIG_PATH = path.join(ROOT, 'release.config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return { ...DEFAULTS };
  let user;
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    die(`release.config.json 解析失败：${e.message}`);
  }
  const merged = { ...DEFAULTS };
  for (const [k, v] of Object.entries(user)) {
    if (!(k in DEFAULTS)) {
      die(`release.config.json 里有未知字段 "${k}"`, `可用字段：${Object.keys(DEFAULTS).join(', ')}`);
    }
    merged[k] = v;
  }
  return merged;
}

const CFG = loadConfig();
const PLUGIN_DIR_NAME = CFG.packageName;
const UA = `${CFG.packageName}-release`;

/** 会进 zip 的根级文件（顺序即 zip 内顺序，便于复现） */
const ROOT_FILES = CFG.rootFiles;

/** 会整体递归收进 zip 的目录 */
const PACK_DIRS = CFG.packDirs;

/** 明确排除（相对路径，posix 分隔符）。发版脚本自身不进发布包。 */
const EXCLUDE = new Set(CFG.exclude);

/** 目录名黑名单（出现在路径任一段就跳过） */
const EXCLUDE_DIRS = new Set(CFG.excludeDirs);

// ────────────────────────────────────────────────────────────
// 输出小工具（状态标记用 ASCII，避免旧终端里符号乱码）
// ────────────────────────────────────────────────────────────

let phaseNo = 0;

function phase(title) {
  phaseNo += 1;
  console.log('', `\n${C.c}--- [${phaseNo}] ${title} ---${C.z}`);
}

function ok(msg) {
  console.log(`    ${C.g}[OK]${C.z} ${msg}`);
}

function info(msg) {
  console.log(`    ${C.d}${msg}${C.z}`);
}

function warn(msg) {
  console.log(`    ${C.y}[WARN]${C.z} ${msg}`);
}

/** 致命错误：打印当前阶段并退出 */
function die(msg, hint) {
  console.error(`\n${C.r}[FAIL]${C.z} ${msg}`);
  if (hint) console.error(`       ${hint}`);
  if (phaseNo > 0) console.error(`       (停在第 ${phaseNo} 阶段；修好后用同一版本号重跑即可续接)`);
  process.exit(1);
}

// ────────────────────────────────────────────────────────────
// 参数
// ────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { positional: [], dryRun: false, draft: false, allowDirty: false, skipVerify: false, noPush: false, check: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run' || a === '-n') o.dryRun = true;
    else if (a === '--draft') o.draft = true;
    else if (a === '--allow-dirty') o.allowDirty = true;
    else if (a === '--skip-verify') o.skipVerify = true;
    else if (a === '--no-push') o.noPush = true;
    else if (a === '--check') o.check = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--color' || a === '--no-color') {
      /* 颜色开关在文件顶部就生效了，这里只是别把它当成未知选项 */
    }
    else if (a === '--note') {
      o.note = argv[i + 1];
      if (!o.note) die('--note 后面要跟一段说明文字');
      i += 1;
    } else if (a === '--note-file') {
      o.noteFile = argv[i + 1];
      if (!o.noteFile) die('--note-file 后面要跟文件路径');
      i += 1;
    } else if (a.startsWith('--')) {
      die(`未知选项：${a}（跑 node tools/release.js --help 看用法）`);
    } else {
      o.positional.push(a);
    }
  }
  o.version = o.positional[0];
  // 版本号后面跟的自由文字也当作说明
  if (!o.note && o.positional.length > 1) o.note = o.positional.slice(1).join(' ');
  return o;
}

const HELP = `
用法：node tools/release.js <版本号> [说明...] [选项]

  版本号      必填，形如 0.2.1 或 v0.2.1（只接受 主.次.修 三段数字）
  说明        可选，覆盖自动从 git 提交生成的变更列表

选项：
  -n, --dry-run    只做本地构建（改版本 → 自检 → 打包 → SHA-256）
                   结束时把版本号文件还原，不改 git、不发网络请求
  --check          只读检查：凭据能否用、仓库对不对、该版本是否已有 Release
                   零副作用，适合正式发版前先跑一遍
  --draft          建"草稿 Release"（别人看不到），你在网页上确认后手动发布
  --allow-dirty    允许工作区有未提交改动；这些改动会一起进发版提交
  --no-push        只本地 commit + tag，不 push
  --skip-verify    跳过"下载回来比对 SHA-256"这一步（不建议）
  --color          强制彩色输出（管道/日志里也能看清状态标记）
  --no-color       关闭颜色
  -h, --help       显示本帮助

换到别的项目（release.config.json）：

  这个脚本按 Eagle 插件写的，但配置都能换。在工程根目录放一份
  release.config.json（与 manifest.json 同级），字段全是可选的，
  不写就沿用内置默认值：

    packageName    附件名与 zip 内顶层目录名（默认 eagle-video-player）
    displayName    Release 正文与横幅里的名字
    rootFiles      进 zip 的根级文件列表
    packDirs       整体递归打包的目录
    exclude        额外排除的相对路径
    excludeDirs    目录名黑名单
    selfcheck      发版前自检脚本（相对路径；空字符串 = 跳过）
    versionFile    版本号所在文件（默认 manifest.json，可换 package.json）
    versionField   版本号字段名（默认 version）
    releaseBody    自定义 Release 正文，支持占位符：
                   {{name}} {{ver}} {{zipName}} {{size}} {{sha}} {{changes}} {{repoUrl}}

  版本号字段用正则就地改写，不依赖 JSON 也不依赖 Eagle 的 manifest 结构，
  所以换成 package.json / pyproject 风格的文件也能用（只要该行形如
  "version": "1.2.3"）。

例：
  node tools/release.js 0.2.1
  node tools/release.js 0.2.1 --note "播放列表折叠时视频不重排了"
  node tools/release.js 0.3.0 --dry-run
`;

function showHelp() {
  console.log(HELP);
  process.exit(0);
}

// ────────────────────────────────────────────────────────────
// 通用
// ────────────────────────────────────────────────────────────

/** 同步执行 git，返回 stdout；失败抛出含 stderr 的错误 */
function git(args, opts = {}) {
  try {
    return cp.execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...opts,
    }).trim();
  } catch (e) {
    const stderr = (e.stderr || '').toString().trim();
    const err = new Error(`git ${args.join(' ')} 失败：${stderr || e.message}`);
    err.stderr = stderr;
    throw err;
  }
}

/** git 是否成功（不抛错），用于探测 */
function gitOk(args) {
  try {
    cp.execFileSync('git', args, { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** 终端显示宽度：中日韩全角与常见全角标点算 2 格，其余算 1 格 */
function visualWidth(str) {
  let w = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0);
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6);
    w += wide ? 2 : 1;
  }
  return w;
}

function prettySize(n) {
  return `${n.toLocaleString('en-US')} 字节`;
}

function sha256Of(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ────────────────────────────────────────────────────────────
// 版本号
// ────────────────────────────────────────────────────────────

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

function parseVersion(input) {
  if (!input) {
    die('缺少版本号', '例：node tools/release.js 0.2.1（先跑 --dry-run 预演一次更稳妥）');
  }
  const m = VERSION_RE.exec(input.trim());
  if (!m) {
    die(`版本号 "${input}" 不合法`, '只接受 主.次.修 三段数字，例如 0.2.1 或 v0.2.1');
  }
  const ver = `${m[1]}.${m[2]}.${m[3]}`;
  return { ver, tag: `v${ver}`, major: +m[1], minor: +m[2], patch: +m[3] };
}

function compareVer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

// ────────────────────────────────────────────────────────────
// 版本号文件（默认 manifest.json；可由 CFG.versionFile / CFG.versionField 改）
// ────────────────────────────────────────────────────────────

const MANIFEST_PATH = path.join(ROOT, CFG.versionFile);
const VF = CFG.versionField;
/** 字段名里的正则特殊字符要转义 */
const VF_ESCAPED = VF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) die(`找不到 ${CFG.versionFile}`);
  const src = fs.readFileSync(MANIFEST_PATH, 'utf8');
  // 取值不靠 JSON.parse，换成 package.json 这类也照样能用
  const m = src.match(new RegExp(`"${VF_ESCAPED}"[ \\t]*:[ \\t]*"([^"]*)"`));
  if (!m) die(`${CFG.versionFile} 里找不到 "${VF}" 字段`);
  return { version: m[1], raw: src };
}

/**
 * 改写版本号字段，保持原有缩进与换行风格。
 * 返回原文件内容（用于还原）。
 */
function setManifestVersion(ver) {
  const original = fs.readFileSync(MANIFEST_PATH, 'utf8');
  // 优先匹配行首缩进的写法（manifest.json / 常规 package.json）；
  // 找不到再退回不锚定的写法（单行 JSON 如 {"version":"1.0.0"} 也能改）
  const reLine = new RegExp(`^([ \\t]*)"${VF_ESCAPED}"([ \\t]*):([ \\t]*)"[^"]*"`, 'm');
  const reAny = new RegExp(`"${VF_ESCAPED}"([ \\t]*):([ \\t]*)"[^"]*"`);
  let re = reLine;
  if (!reLine.test(original)) {
    if (!reAny.test(original)) die(`${CFG.versionFile} 里定位不到 "${VF}" 字段`, '手工检查该字段的写法');
    re = reAny;
  }
  const next = re === reLine
    ? original.replace(reLine, `$1"${VF}"$2:$3"${ver}"`)
    : original.replace(reAny, `"${VF}"$1:$2"${ver}"`);
  fs.writeFileSync(MANIFEST_PATH, next, 'utf8');
  return original;
}

function restoreManifest(original) {
  fs.writeFileSync(MANIFEST_PATH, original, 'utf8');
}

// ────────────────────────────────────────────────────────────
// 自检
// ────────────────────────────────────────────────────────────

function runSelfcheck() {
  if (!CFG.selfcheck) {
    warn('release.config.json 里 selfcheck 为空，跳过发版前自检');
    return;
  }
  const script = path.join(ROOT, CFG.selfcheck);
  if (!fs.existsSync(script)) {
    die(
      `找不到 ${CFG.selfcheck}，无法在发版前自检`,
      '在 release.config.json 里把 selfcheck 改成实际脚本，或设为空字符串跳过',
    );
  }
  const r = cp.spawnSync(process.execPath, [script], { cwd: ROOT, encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trimEnd();
  out.split('\n').forEach((line) => {
    if (line.trim()) console.log(`    ${C.d}│ ${line}${C.z}`);
  });
  if (r.status !== 0) {
    die(`自检未通过（退出码 ${r.status}）`, `先修到 node ${CFG.selfcheck} 全绿再发版`);
  }
}

// ────────────────────────────────────────────────────────────
// ZIP 写入（零依赖，Node zlib + 手写中央目录）
// ────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosStamp(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xFFFF, day: day & 0xFFFF };
}

/**
 * 收集要打包的文件。
 * @returns {{rel: string, abs: string, mtime: Date}[]}
 */
function collectFiles() {
  const entries = [];
  const ignored = [];

  const push = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    entries.push({ rel: rel.split(path.sep).join('/'), abs, mtime: st.mtime });
  };

  for (const f of ROOT_FILES) {
    if (fs.existsSync(path.join(ROOT, f))) push(f);
  }

  const walk = (relDir) => {
    const absDir = path.join(ROOT, relDir);
    if (!fs.existsSync(absDir)) return;
    const names = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const d of names) {
      const rel = path.posix.join(relDir.split(path.sep).join('/'), d.name);
      if (EXCLUDE_DIRS.has(d.name)) { ignored.push(rel); continue; }
      if (d.isDirectory()) { walk(path.posix.join(relDir, d.name)); continue; }
      if (!d.isFile()) continue;
      if (/\.zip$/i.test(d.name)) { ignored.push(rel); continue; }
      if (EXCLUDE.has(rel)) { ignored.push(rel); continue; }
      push(rel);
    }
  };

  for (const d of PACK_DIRS) walk(d);

  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  if (ignored.length) info(`已排除 ${ignored.length} 项：${ignored.join(', ')}`);
  return entries;
}

/**
 * 把一个文件表做成 zip 的 Buffer。
 * @param {{rel:string, abs:string, mtime:Date}[]} files
 */
/**
 * 把一个文件表做成 zip 的 Buffer。
 *
 * 全部条目共用同一个时间戳（由调用方传入），而不是各自的文件 mtime。
 * 这样"内容相同 ⇒ zip 字节完全相同 ⇒ SHA-256 相同"：dry-run 算出的 SHA
 * 与真实发版一致，用户下载后可以自行核对，也便于事后复现。
 *
 * @param {{rel:string, abs:string, mtime:Date}[]} files
 * @param {Date} stampDate 全部条目使用的修改时间
 */
function buildZip(files, stampDate) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { time, day } = dosStamp(stampDate);

  if (files.length > 0xFFFF) die(`文件数 ${files.length} 超过 ZIP 上限 65535`);

  for (const f of files) {
    const raw = fs.readFileSync(f.abs);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(`${PLUGIN_DIR_NAME}/${f.rel}`, 'utf8');

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034B50, 0);          // local file header 签名
    lfh.writeUInt16LE(20, 4);                  // 解压所需版本 2.0
    lfh.writeUInt16LE(0x0800, 6);              // bit 11：文件名 UTF-8
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(time, 10);
    lfh.writeUInt16LE(day, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);                  // extra field 长度

    localParts.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014B50, 0);          // central directory 签名
    cdh.writeUInt16LE(20, 4);                  // version made by（低位 20 / 高位 0 = MS-DOS）
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(time, 12);
    cdh.writeUInt16LE(day, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);                  // extra
    cdh.writeUInt16LE(0, 32);                  // comment
    cdh.writeUInt16LE(0, 34);                  // 起始磁盘号
    cdh.writeUInt16LE(0, 36);                  // 内部属性
    cdh.writeUInt32LE(0, 38);                  // 外部属性
    cdh.writeUInt32LE(offset, 42);             // 本地头偏移

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  if (offset > 0xFFFFFFFF) die('打包结果超过 4 GB，需要 ZIP64（本脚本未实现）');

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

// ────────────────────────────────────────────────────────────
// 取 token（全程不落盘、不打印）
// ────────────────────────────────────────────────────────────

function tokenFromEnv() {
  for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PERSONAL_ACCESS_TOKEN']) {
    const v = process.env[k];
    if (v && v.trim()) return { token: v.trim(), from: `环境变量 ${k}` };
  }
  return null;
}

function tokenFromGitCredential() {
  const input = 'protocol=https\nhost=github.com\n\n';
  try {
    const out = cp.execFileSync('git', ['-c', 'credential.helper=wincred', 'credential', 'fill'], {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 20000,
    });
    const m = /^password=(.+)$/m.exec(out);
    if (m && m[1].trim()) return { token: m[1].trim(), from: 'Windows 凭据管理器（git helper=wincred）' };
  } catch {
    /* 落到下一种方式 */
  }
  return null;
}

function tokenFromGitCredentialsFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const p = path.join(home, '.git-credentials');
  if (!home || !fs.existsSync(p)) return null;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.includes('github.com')) continue;
    const m = /^https:\/\/([^:@]+):([^@]+)@github\.com/m.exec(line.trim());
    if (m && m[2]) return { token: decodeURIComponent(m[2]), from: '~/.git-credentials' };
  }
  return null;
}

function getToken() {
  const found = tokenFromEnv() || tokenFromGitCredential() || tokenFromGitCredentialsFile();
  if (!found) {
    die(
      '拿不到 GitHub token',
      '三种方式都不通。可设环境变量 GITHUB_TOKEN，或用 git 凭据管理器存一份 github.com 的 HTTPS 凭据',
    );
  }
  ok(`已取得凭据（来源：${found.from}，长度 ${found.token.length}，不显示内容）`);
  return found.token;
}

// ────────────────────────────────────────────────────────────
// GitHub REST
// ────────────────────────────────────────────────────────────

let TOKEN = null;

async function gh(method, endpoint, opts = {}) {
  const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint}`;
  const headers = {
    Accept: opts.accept || 'application/vnd.github+json',
    Authorization: `Bearer ${TOKEN}`,
    'User-Agent': UA,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  let body;
  if (opts.raw) {
    headers['Content-Type'] = opts.contentType || 'application/octet-stream';
    body = opts.raw;
  } else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }

  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(opts.timeout || 120000) });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    if (opts.allow404 && res.status === 404) return { status: 404, data: null };
    const msg = (data && data.message) || text || `HTTP ${res.status}`;
    const err = new Error(`${method} ${url} → HTTP ${res.status}：${msg}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return { status: res.status, data };
}

/**
 * 下载 Release 资产的字节。
 *
 * 为什么要绕这么一圈（实测得出的教训）：
 *   - 草稿（draft）Release 的 browser_download_url 是 404 —— 草稿对外不存在，
 *     连它生成的那个 untagged-xxxx 路径也取不到。
 *   - 唯一可靠的方式是 API 资产端点 GET /repos/{o}/{r}/releases/assets/{id}，
 *     它会 302 到 S3 预签名地址。
 *   - 跟随这个 302 时**必须去掉 Authorization 头**，否则 S3 会以
 *     "only one auth mechanism allowed" 拒绝。
 * 这样写对正式 Release 同样适用，所以不区分 draft / 正式。
 */
async function downloadAssetBytes(owner, repo, assetId) {
  const apiUrl = `${API_BASE}/repos/${owner}/${repo}/releases/assets/${assetId}`;
  const first = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'User-Agent': UA,
      Accept: 'application/octet-stream',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(120000),
  });

  if (first.status >= 300 && first.status < 400) {
    const loc = first.headers.get('location');
    if (!loc) throw new Error('下载重定向缺少 Location 头');
    const second = await fetch(loc, {
      headers: { 'User-Agent': UA }, // 预签名地址：不能重复认证
      redirect: 'follow',
      signal: AbortSignal.timeout(180000),
    });
    if (!second.ok) throw new Error(`跟随重定向后下载失败：HTTP ${second.status}`);
    return Buffer.from(await second.arrayBuffer());
  }
  if (!first.ok) throw new Error(`下载资产失败：HTTP ${first.status}`);
  return Buffer.from(await first.arrayBuffer());
}

/** 从 git remote 解析 owner/repo */
function resolveRepo() {
  let remoteUrl;
  try {
    remoteUrl = git(['remote', 'get-url', 'origin']);
  } catch {
    die('仓库没有名为 origin 的 remote', '先 git remote add origin https://github.com/<你>/<仓库>.git');
  }
  const patterns = [
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/,
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/,
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/,
  ];
  for (const re of patterns) {
    const m = re.exec(remoteUrl.trim());
    if (m) return { owner: m[1], repo: m[2], remoteUrl: remoteUrl.trim() };
  }
  die(`看不懂 remote 地址：${remoteUrl}`, '只支持 github.com 的 HTTPS / SSH 形式');
}

// ────────────────────────────────────────────────────────────
// 变更说明
// ────────────────────────────────────────────────────────────

/**
 * HEAD 的提交时间，用作 zip 条目的统一时间戳。
 * 取上一个提交（而非当前时刻）是刻意的：dry-run 与真实发版会得到逐字节相同的 zip，
 * 因此 dry-run 打印的 SHA-256 就是最终产物的 SHA-256。
 */
function headCommitDate() {
  try {
    const sec = git(['log', '-1', '--format=%ct']).trim();
    if (/^\d+$/.test(sec)) return new Date(Number(sec) * 1000);
  } catch {
    /* 没有 git 仓库或还没有提交，退回当前时间 */
  }
  return new Date();
}

function previousTag(curTag) {
  const tags = git(['tag', '-l', 'v*', '--sort=-v:refname']).split('\n').filter(Boolean);
  const others = tags.filter((t) => t !== curTag);
  return others[0] || null;
}

function changelogFromGit(prevTag) {
  const range = prevTag ? `${prevTag}..HEAD` : 'HEAD';
  let lines;
  try {
    lines = git(['log', range, '--pretty=format:%s', '--no-merges']).split('\n');
  } catch {
    return '- （无可用的提交记录）';
  }
  const kept = lines
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^release:\s*v\d/i.test(l)); // 去掉发版自身那条提交
  if (!kept.length) return '- （本次没有独立的代码提交）';
  return kept.map((l) => `- ${l}`).join('\n');
}

const DEFAULT_BODY_TAIL = `
## 本次变更

{{changes}}

## 附件校验

| 项 | 值 |
| --- | --- |
| 文件 | \`{{zipName}}\` |
| 大小 | {{size}} |
| SHA-256 | \`{{sha}}\` |

Windows 上校验下载结果：

\`\`\`powershell
Get-FileHash .${'\\'}{{zipName}} -Algorithm SHA256
\`\`\`

更详细的说明：{{repoUrl}}
`;

/**
 * 拼 Release 正文。
 * 配置了 releaseBody 就用它（可含 {{…}} 占位符），否则用内置通用模板。
 * 占位符：{{name}} {{ver}} {{zipName}} {{size}} {{sha}} {{changes}} {{repoUrl}}
 */
function buildReleaseBody({ ver, sizeText, sha, changelog, note, repoUrl }) {
  const changes = note ? note.trim() : changelog;
  const zipName = `${PLUGIN_DIR_NAME}-${ver}.zip`;
  const tpl = CFG.releaseBody
    ? `${CFG.releaseBody}\n${DEFAULT_BODY_TAIL}`
    : `${CFG.displayName} **v${ver}**。\n${DEFAULT_BODY_TAIL}`;

  const vars = {
    name: CFG.displayName,
    ver,
    zipName,
    size: sizeText,
    sha,
    changes,
    repoUrl,
  };
  return tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// ────────────────────────────────────────────────────────────
// 主流程
// ────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) showHelp();

  const { ver, tag } = parseVersion(opts.version);
  const zipName = `${PLUGIN_DIR_NAME}-${ver}.zip`;
  const zipPath = path.join(ROOT, zipName);

  console.log(`${C.c}
╔══════════════════════════════════════════════════════════════╗
║  ${CFG.displayName} · 发版 v${ver}${" ".repeat(Math.max(0, 62 - visualWidth(CFG.displayName) - ver.length))}║
╚══════════════════════════════════════════════════════════════╝${C.z}`);

  if (opts.dryRun) warn(`dry-run 模式：不 commit、不 push、不发 Release、不上传；结束会还原 ${CFG.versionFile}`);

  let manifestOriginal = null; // 一旦写版本就记下原文，失败时还原

  try {
    // ── 1. 版本与仓库前置检查
    phase('版本号与仓库检查');
    const manifest = readManifest();
    const currentVer = manifest.version;
    info(`${CFG.versionFile} 当前版本：${currentVer} → 目标 ${ver}`);

    if (compareVer(ver, currentVer) < 0) {
      die(`版本号倒退了：${ver} < ${currentVer}`, '发版只应递增；确认是否写错');
    }
    if (ver === currentVer) {
      warn(`版本号未变（${ver}）—— 如果上次发版中途失败，这是正常的续跑；否则请换一个更大的版本号`);
    }

    if (!gitOk(['rev-parse', '--git-dir'])) {
      die('这里不是 git 仓库，发版脚本需要 git', `在 ${ROOT} 里 git init 并关联 remote`);
    }
    const dirty = git(['status', '--porcelain']).split('\n').filter((l) => l.trim() && !/^\?\?.*\.zip/i.test(l));
    if (dirty.length && !opts.allowDirty && !opts.dryRun && !opts.check) {
      console.error(dirty.map((l) => `       ${l}`).join('\n'));
      die(
        `工作区有 ${dirty.length} 项未提交改动`,
        '先提交干净；若确实要连这些改动一起发版，加 --allow-dirty',
      );
    }
    if (dirty.length) warn(`工作区有 ${dirty.length} 项改动（已允许一起提交）`);

    if (!git(['config', 'user.name'])) {
      die('git 没配 user.name，commit 会失败', `git config user.name "你的名字" 与 git config user.email "你的邮箱"`);
    }
    ok(`git 就绪：${git(['config', 'user.name'])} <${git(['config', 'user.email'])}>`);

    // ── --check：只读探测凭据与远端，零副作用
    if (opts.check) {
      phase('凭据与远端检查（只读，零副作用）');
      TOKEN = getToken();
      const repo = resolveRepo();
      info(`remote：${repo.remoteUrl}`);
      info(`仓库：${repo.owner}/${repo.repo}`);
      const me = await gh('GET', '/user');
      ok(`token 身份：${me.data.login}`);
      const rel = await gh('GET', `/repos/${repo.owner}/${repo.repo}/releases/tags/${tag}`, { allow404: true });
      if (rel.data) ok(`tag ${tag} 已有 Release（id ${rel.data.id}）：${rel.data.html_url}`);
      else ok(`tag ${tag} 还没有 Release`);

      const perms = await gh('GET', `/repos/${repo.owner}/${repo.repo}`);
      info(`仓库可见性：${perms.data.private ? '私有' : '公开'}，默认分支 ${perms.data.default_branch}`);
      if (perms.data.permissions) {
        const p = perms.data.permissions;
        ok(`你的权限：admin=${p.admin} push=${p.push} pull=${p.pull}`);
        if (!p.push) warn('这个 token 对该仓库没有 push 权限，正式发版会失败');
      }
      console.log(`
${C.g}检查通过${C.z} —— 凭据可用、仓库可访问。正式发版：
  node tools/release.js ${ver}
若想先看到成品再决定：node tools/release.js ${ver} --draft`);
      return;
    }

    // ── 2. 写版本号
    phase(`写入 ${CFG.versionFile} 的 ${CFG.versionField}`);
    if (ver === currentVer) {
      ok(`版本号已是 ${ver}，跳过改写`);
    } else {
      manifestOriginal = setManifestVersion(ver);
      ok(`${CFG.versionFile} 的 ${CFG.versionField} = ${ver}`);
    }

    // ── 3. 自检
    phase('发版前自检');
    runSelfcheck();
    ok('自检通过');

    // ── 4. 打包
    phase('打包 zip');
    const files = collectFiles();
    const zipBuf = buildZip(files, headCommitDate());
    fs.writeFileSync(zipPath, zipBuf);
    ok(`${zipName}  ${prettySize(zipBuf.length)}  ${files.length} 个文件`);
    for (const f of files) info(`· ${f.rel}`);

    // ── 5. 校验和
    phase('计算 SHA-256');
    const sha = sha256Of(zipBuf);
    ok(`SHA-256 ${sha}`);

    if (opts.dryRun) {
      if (manifestOriginal) restoreManifest(manifestOriginal);
      console.log(`
${C.y}dry-run 结束${C.z}
  zip 已生成：${zipPath}
  仅作检查用；${CFG.versionFile} 已还原到 ${currentVer}，git 状态未改动。
  正式发版：node tools/release.js ${ver}`);
      return;
    }

    // ── 6. 本地 git：commit + tag
    phase('提交与打 tag');
    const stagedArgs = opts.allowDirty ? ['add', '-A'] : ['add', CFG.versionFile];
    git(stagedArgs);
    const hasStaged = !gitOk(['diff', '--cached', '--quiet']);
    if (hasStaged) {
      git(['commit', '-m', `release: v${ver}`]);
      ok(`已提交：release: v${ver}`);
    } else {
      ok('没有需要提交的改动（版本号已是目标值）');
    }

    const tagExists = gitOk(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
    if (tagExists) {
      ok(`tag ${tag} 已存在，跳过创建`);
    } else {
      git(['tag', '-a', tag, '-m', `v${ver}`]);
      ok(`已创建 tag ${tag}`);
    }

    // ── 7. push
    if (opts.noPush) {
      warn('--no-push：跳过 push，Release 相关步骤也一并跳过');
    } else {
      phase('推送到 GitHub');
      const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
      git(['push', 'origin', branch]);
      ok(`已推送 ${branch}`);
      const remoteTag = gitOk(['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${tag}`]);
      if (!remoteTag) {
        git(['push', 'origin', tag]);
        ok(`已推送 tag ${tag}`);
      } else {
        ok(`tag ${tag} 已在远端，跳过`);
      }
    }

    if (opts.noPush) {
      console.log(`\n${C.g}本地部分完成${C.z}：${zipName}，tag ${tag}（未 push）`);
      return;
    }

    // ── 8. Release
    phase('创建 / 复用 Release');
    TOKEN = getToken();
    const repo = resolveRepo();
    const repoUrl = `https://github.com/${repo.owner}/${repo.repo}`;
    info(`仓库：${repo.owner}/${repo.repo}`);

    const me = await gh('GET', '/user');
    ok(`token 身份：${me.data.login}`);

    const existing = await gh('GET', `/repos/${repo.owner}/${repo.repo}/releases/tags/${tag}`, { allow404: true });
    let release;
    if (existing.data) {
      release = existing.data;
      ok(`Release 已存在（id ${release.id}），复用：${release.html_url}`);
    } else {
      const changelog = changelogFromGit(previousTag(tag));
      if (!opts.note && !opts.noteFile) info('变更列表由 git 提交自动生成');
      let note = opts.note;
      if (!note && opts.noteFile) note = fs.readFileSync(path.resolve(ROOT, opts.noteFile), 'utf8');
      const body = buildReleaseBody({
        ver,
        sizeText: prettySize(zipBuf.length),
        sha,
        changelog,
        note,
        repoUrl,
      });
      const created = await gh('POST', `/repos/${repo.owner}/${repo.repo}/releases`, {
        json: {
          tag_name: tag,
          name: `v${ver}`,
          body,
          draft: !!opts.draft,
          prerelease: false,
        },
      });
      release = created.data;
      ok(`已创建${opts.draft ? '草稿 ' : ''}Release（id ${release.id}）：${release.html_url}`);
    }

    // ── 9. 上传资产
    phase(`上传 ${zipName}`);
    const assets = await gh('GET', `/repos/${repo.owner}/${repo.repo}/releases/${release.id}/assets?per_page=100`);
    const same = (assets.data || []).find((a) => a.name === zipName);
    if (same) {
      await gh('DELETE', `/repos/${repo.owner}/${repo.repo}/releases/assets/${same.id}`);
      warn(`已删除同名的旧资产（id ${same.id}），准备重传`);
    }
    const uploaded = await gh(
      'POST',
      `${UPLOAD_BASE}/repos/${repo.owner}/${repo.repo}/releases/${release.id}/assets?name=${encodeURIComponent(zipName)}`,
      { raw: zipBuf, contentType: 'application/zip', timeout: 180000 },
    );
    ok(`上传完成：${uploaded.data.name}  ${prettySize(uploaded.data.size)}  state=${uploaded.data.state}`);
    const assetId = uploaded.data.id;
    info(`下载直链：${uploaded.data.browser_download_url}`);
    if (release.draft) {
      info('注意：这是草稿 Release，上面的直链要到发布后才生效（现在访问会 404）');
    }

    // ── 10. 回下载校验
    if (opts.skipVerify) {
      warn('--skip-verify：跳过回下载校验');
    } else {
      phase('回下载校验 SHA-256');
      const got = await downloadAssetBytes(repo.owner, repo.repo, assetId);
      const gotSha = sha256Of(got);
      if (got.byteLength !== zipBuf.length || gotSha !== sha) {
        die(
          `回下载的内容与本地不一致（大小 ${got.byteLength} vs ${zipBuf.length}，SHA ${gotSha.slice(0, 12)}… vs ${sha.slice(0, 12)}…）`,
          '远端资产可能损坏，删掉后重跑本脚本',
        );
      }
      ok(`校验通过：${prettySize(got.byteLength)}，SHA-256 一致`);
    }

    // ── 完成
    console.log(`
${C.g}发版完成 v${ver}${C.z}

  Release : ${release.html_url}
  附件    : ${uploaded.data.browser_download_url}
  大小    : ${prettySize(zipBuf.length)}
  SHA-256 : ${sha}
  tag     : ${tag}${opts.draft ? '\n  状态    : 草稿（draft）—— 需到网页上点 "Publish release" 才对他人可见' : ''}

  本地 zip 留在：${zipPath}（已被 .gitignore 忽略）
`);
  } catch (e) {
    if (manifestOriginal) {
      restoreManifest(manifestOriginal);
      console.error(`\n${C.y}已把 ${CFG.versionFile} 还原到 ${currentVer}${C.z}`);
    }
    console.error(`\n${C.r}[FAIL]${C.z} ${e.message}`);
    if (e.stack && process.env.RELEASE_DEBUG) console.error(e.stack);
    console.error(`\n修复后可直接重跑同一版本号：node tools/release.js ${ver}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`\n${C.r}[FAIL]${C.z} ${e && e.message ? e.message : e}`);
  if (process.env.RELEASE_DEBUG && e && e.stack) console.error(e.stack);
  process.exit(1);
});
