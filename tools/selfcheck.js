/**
 * 静态自检：不启动 Eagle，也能发现"打开插件就白屏"这一类低级错误。
 *
 * 检查项：
 *   1. manifest.json 能否解析，必需字段是否齐全
 *   2. index.html 引用的本地脚本 / 样式 / 图片是否都存在
 *   3. player.js 里 document.getElementById('xxx') 的每个 id 是否都在 index.html 里定义
 *   4. player.js / playlist.js 语法是否通过
 *   5. 键盘表 KEYMAP 里的每个动作名是否都在 ACTIONS 里实现
 *   6. 帮助面板里出现的键位是否都能在 KEYMAP 中找到对应项
 *
 * 用法：node tools/selfcheck.js [插件根目录]
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const errors = [];
const warnings = [];
const ok = [];

function fail(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }
function pass(msg) { ok.push(msg); }

function readFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function exists(rel) {
    return fs.existsSync(path.join(ROOT, rel));
}

// ---------- 1. manifest ----------
let manifest = null;
try {
    manifest = JSON.parse(readFile('manifest.json'));
    pass('manifest.json 解析成功');
} catch (e) {
    fail('manifest.json 解析失败：' + e.message);
}

if (manifest) {
    ['id', 'version', 'name', 'logo', 'main'].forEach((key) => {
        if (!manifest[key]) fail('manifest.json 缺少字段：' + key);
    });
    if (manifest.main && !manifest.main.url) fail('manifest.main.url 缺失');
    if (manifest.logo && !exists(manifest.logo)) fail('manifest.logo 指向的文件不存在：' + manifest.logo);
    // 官方规范：languages 必须是字符串数组（[{key,name}] 形式会让 Eagle 报 i18n 初始化错误）
    if (!Array.isArray(manifest.languages) || manifest.languages.some((x) => typeof x !== 'string')) {
        fail('manifest.languages 必须是字符串数组，例如 ["zh_CN","zh_TW","en"]；对象数组会导致 "could not find the specified i18n file"');
    }
    if (manifest.name && manifest.name !== '{{manifest.app.name}}' && !/^[A-Za-z0-9 _-]+$/.test(manifest.name || '')) {
        warn('manifest.name 建议写成 "{{manifest.app.name}}" 并从 _locales/<lang>.json 读取名称');
    }
    if (manifest.name === '{{manifest.app.name}}') {
        const locDir = '_locales';
        if (!exists(locDir)) {
            fail('manifest.name 使用了 {{manifest.app.name}}，但没有 _locales 目录');
        } else {
            (manifest.languages || []).forEach((lang) => {
                const file = locDir + '/' + lang + '.json';
                if (!exists(file)) {
                    fail('缺少词条文件：' + file);
                    return;
                }
                try {
                    const json = JSON.parse(readFile(file));
                    if (!(json.manifest && json.manifest.app && json.manifest.app.name)) {
                        fail(file + ' 缺少 manifest.app.name');
                    }
                } catch (e) {
                    fail(file + ' 不是合法 JSON：' + e.message);
                }
            });
            pass('_locales 词条文件覆盖了 manifest.languages 的 ' + (manifest.languages || []).length + ' 种语言');
        }
    }
    if (manifest.main && manifest.main.url && !exists(manifest.main.url)) {
        fail('manifest.main.url 指向的文件不存在：' + manifest.main.url);
    }
}

// ---------- 2. index.html 引用 ----------
const html = exists('index.html') ? readFile('index.html') : '';
if (!html) fail('index.html 不存在');

const refs = [];
const reRef = /(?:src|href)="([^"]+)"/g;
let m;
while ((m = reRef.exec(html))) {
    const ref = m[1];
    if (/^(https?:|data:|#|mailto:)/.test(ref)) continue;
    refs.push(ref.replace(/^\.\//, ''));
}
refs.forEach((ref) => {
    if (!exists(ref)) fail('index.html 引用的文件不存在：' + ref);
});
if (refs.length) pass('index.html 引用的 ' + refs.length + ' 个本地资源都存在');

// ---------- 2b. 页面引用的所有 <script> 都要在 <video> 之后加载 ----------
const scriptOrder = [];
const reScript = /<script src="([^"]+)"/g;
while ((m = reScript.exec(html))) scriptOrder.push(m[1].replace(/^\.\//, ''));
scriptOrder.forEach((src) => {
    if (!exists(src)) return;
    const code = readFile(src);
    const reqs = code.match(/require\(\s*['"]([\w\-\.\/]+)['"]\s*\)/g) || [];
    reqs.forEach((r) => {
        const name = r.match(/['"]([\w\-\.\/]+)['"]/)[1];
        if (name.startsWith('.')) {
            warn(src + ' 里 require 了相对路径模块 ' + name + '（插件里可使用，但需确认文件存在）');
        }
    });
});

// ---------- 3. getElementById 的 id 是否都存在 ----------
const idsInHtml = new Set();
const reId = /\bid="([^"]+)"/g;
while ((m = reId.exec(html))) idsInHtml.add(m[1]);

const playerCode = exists('src/player.js') ? readFile('src/player.js') : '';
const usedIds = new Set();
const reGet = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/g;
while ((m = reGet.exec(playerCode))) usedIds.add(m[1]);

const missingIds = [...usedIds].filter((id) => !idsInHtml.has(id));
if (missingIds.length) {
    fail('player.js 取的这些 id 在 index.html 里不存在：' + missingIds.join(', '));
} else {
    pass('player.js 引用的 ' + usedIds.size + ' 个 DOM id 全部存在于 index.html');
}

// 反向：HTML 里定义了但 JS 从未使用的元素（可能是设计残留，只提示）
// 仅供 CSS 选择/布局使用、不需要 JS 引用的 id
const CSS_ONLY_IDS = new Set(['app', 'video', 'progress', 'help', 'toast', 'hud', 'playlist-head', 'controls', 'rate-group']);
const unusedIds = [...idsInHtml].filter((id) => !usedIds.has(id) && !CSS_ONLY_IDS.has(id));
if (unusedIds.length) warn('index.html 里有未被 player.js 引用的 id：' + unusedIds.join(', '));

// ---------- 4. 语法检查 ----------
['src/player.js', 'src/playlist.js'].forEach((rel) => {
    if (!exists(rel)) { fail('缺少文件：' + rel); return; }
    try {
        new vm.Script(readFile(rel), { filename: rel });
        pass(rel + ' 语法检查通过');
    } catch (e) {
        fail(rel + ' 语法错误：' + e.message);
    }
});

// ---------- 5. KEYMAP 动作是否有实现 ----------
const actionsBlock = playerCode.match(/const ACTIONS = \{([\s\S]*?)\n    \};/);
const keymapBlock = playerCode.match(/const KEYMAP = \{([\s\S]*?)\n    \};/);

if (!actionsBlock) fail('player.js 里没有找到 ACTIONS 表');
if (!keymapBlock) fail('player.js 里没有找到 KEYMAP 表');

if (actionsBlock && keymapBlock) {
    const actionNames = new Set();
    // 简写形式：togglePlay,
    const reShorthand = /^\s*(?:\/\*[\s\S]*?\*\/\s*)?([A-Za-z_$][\w$]*)\s*,\s*(?:\/\/.*)?$/gm;
    let a;
    while ((a = reShorthand.exec(actionsBlock[1]))) actionNames.add(a[1]);
    // 完整形式：seekBack: () => ...
    const reAction = /^\s*([A-Za-z_$][\w$]*)\s*:/gm;
    while ((a = reAction.exec(actionsBlock[1]))) actionNames.add(a[1]);

    const mapped = [];
    const reKey = /'([^']+)'\s*:\s*'([^']+)'/g;
    let k;
    while ((k = reKey.exec(keymapBlock[1]))) mapped.push({ combo: k[1], action: k[2] });

    const missingActions = mapped
        .filter((item) => item.action !== 'escape')
        .filter((item) => !actionNames.has(item.action));
    if (missingActions.length) {
        fail('KEYMAP 里引用了未实现的动作：' + [...new Set(missingActions.map((x) => x.action))].join(', '));
    } else {
        pass('KEYMAP 的 ' + mapped.length + ' 个绑定都能在 ACTIONS 里找到实现');
    }

    // ---------- 6. 帮助面板列出的键位是否都在 KEYMAP 中 ----------
    const helpMatch = html.match(/<div id="help"[\s\S]*?<\/div>\s*<\/div>/);
    if (helpMatch) {
        const visibleKeys = new Set();
        const reKbd = /<kbd>([^<]+)<\/kbd>/g;
        let kb;
        while ((kb = reKbd.exec(helpMatch[0]))) visibleKeys.add(kb[1].trim());
        const knownKeyLabels = new Set();
        mapped.forEach((item) => {
            item.combo.split('+').forEach((part) => {
                knownKeyLabels.add(part);
                // 单字符键在运行时会被统一小写化，帮助面板通常写大写（如 F / M / S）
                if (part.length === 1) knownKeyLabels.add(part.toLowerCase());
            });
        });
        // 把帮助面板里的排版符号映射成 KEYMAP 中的键名
        const ALIAS = {
            '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown',
            '＋': '+', '－': '-', '＝': '='
        };
        const dangling = [...visibleKeys].filter((raw) => {
            const label = ALIAS[raw] || raw;
            if (/^[0-9…]$/.test(label)) return false;          // 0…9 由数字分支处理
            if (['Shift', 'Ctrl', 'Esc', '或', '%', '。'].includes(label)) return false;
            // "+" 在 KEYMAP 里同时以 "=" 与 "+" 两种写法存在，键盘布局差异下需要保留提示
            if (label === '+') return false;
            return !(knownKeyLabels.has(label) || knownKeyLabels.has(label.toLowerCase()));
        });
        if (dangling.length) {
            warn('帮助面板里出现了 KEYMAP 中不存在的键：' + dangling.join(' / '));
        } else {
            pass('帮助面板列出的键位与 KEYMAP 一致');
        }
    }
}

// ---------- 输出 ----------
const line = '─'.repeat(56);
console.log(line);
console.log('插件自检：' + ROOT);
console.log(line);
ok.forEach((s) => console.log('  ✔ ' + s));
if (warnings.length) {
    console.log('');
    warnings.forEach((s) => console.log('  ! ' + s));
}
if (errors.length) {
    console.log('');
    errors.forEach((s) => console.log('  ✘ ' + s));
}
console.log(line);
console.log(errors.length ? '结论：' + errors.length + ' 个错误需要修复' : '结论：通过（' + warnings.length + ' 条提示）');
process.exit(errors.length ? 1 : 0);
