/**
 * 用无头 Chrome + CDP 跑插件页面的交互冒烟测试。
 *
 * 前置：node tools/selfcheck.js 通过；本机 Chrome 可执行。
 * 用法：node tools/run-smoke.js [--verbose]
 *
 * 它会：
 *   1. 启动一个临时无头 Chrome（独立 user-data-dir，不碰你的日常浏览器数据）
 *   2. 打开 index.html（不带 ?demo，避免生成占位视频拖慢）
 *   3. 在页面里调用 POCTest.runKeyboardSmokeTest()
 *   4. 打印每条断言的结果，退出码 = 失败条数是否存在
 */

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = 9411;
const ROOT = path.resolve(__dirname, '..');
const PAGE_URL = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');

const CHROME_CANDIDATES = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];

function findChrome() {
    for (const p of CHROME_CANDIDATES) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function httpGetJSON(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('非 JSON：' + body.slice(0, 200))); }
            });
        }).on('error', reject);
    });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 极简 WebSocket 客户端（只做 text frame，够 CDP 用） */
function makeClient(wsUrl) {
    const net = require('net');
    const crypto = require('crypto');
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');

    return new Promise((resolve, reject) => {
        const sock = net.connect(Number(u.port), u.hostname, () => {
            sock.write(
                'GET ' + u.pathname + ' HTTP/1.1\r\n' +
                'Host: ' + u.hostname + ':' + u.port + '\r\n' +
                'Upgrade: websocket\r\n' +
                'Connection: Upgrade\r\n' +
                'Sec-WebSocket-Key: ' + key + '\r\n' +
                'Sec-WebSocket-Version: 13\r\n\r\n'
            );
        });

        let handshakeDone = false;
        let buf = Buffer.alloc(0);
        let nextId = 1;
        const pending = new Map();

        function send(obj) {
            const payload = Buffer.from(JSON.stringify(obj), 'utf8');
            const len = payload.length;
            let header;
            if (len < 126) {
                header = Buffer.from([0x81, 0x80 | len]);
            } else if (len < 65536) {
                header = Buffer.alloc(4);
                header[0] = 0x81; header[1] = 0x80 | 126;
                header.writeUInt16BE(len, 2);
            } else {
                header = Buffer.alloc(10);
                header[0] = 0x81; header[1] = 0x80 | 127;
                header.writeBigUInt64BE(BigInt(len), 2);
            }
            const mask = crypto.randomBytes(4);
            const masked = Buffer.alloc(len);
            for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
            sock.write(Buffer.concat([header, mask, masked]));
        }

        function sendText(text) { send({ __raw: true, text }); }

        function call(method, params) {
            const id = nextId++;
            // 重新实现：直接构造成 CDP 消息（去掉 __raw）
            const payload = Buffer.from(JSON.stringify({ id, method, params: params || {} }), 'utf8');
            const len = payload.length;
            let header;
            if (len < 126) header = Buffer.from([0x81, 0x80 | len]);
            else if (len < 65536) {
                header = Buffer.alloc(4);
                header[0] = 0x81; header[1] = 0x80 | 126;
                header.writeUInt16BE(len, 2);
            } else {
                header = Buffer.alloc(10);
                header[0] = 0x81; header[1] = 0x80 | 127;
                header.writeBigUInt64BE(BigInt(len), 2);
            }
            const mask = crypto.randomBytes(4);
            const masked = Buffer.alloc(len);
            for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
            sock.write(Buffer.concat([header, mask, masked]));
            return new Promise((res, rej) => pending.set(id, { res, rej }));
        }

        function handleFrames() {
            while (buf.length >= 2) {
                const b1 = buf[1];
                const masked = (b1 & 0x80) !== 0;
                let len = b1 & 0x7f;
                let off = 2;
                if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
                else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
                const maskLen = masked ? 4 : 0;
                if (buf.length < off + maskLen + len) return;
                const maskKey = masked ? buf.slice(off, off + 4) : null;
                const data = buf.slice(off + maskLen, off + maskLen + len);
                if (maskKey) for (let i = 0; i < data.length; i++) data[i] ^= maskKey[i % 4];
                buf = buf.slice(off + maskLen + len);

                const opcode = buf.length >= 0 ? (b1 & 0x0f) : 0;
                const text = data.toString('utf8');
                if (opcode === 1 || opcode === 0) {
                    try {
                        const msg = JSON.parse(text);
                        if (msg.id && pending.has(msg.id)) {
                            const { res, rej } = pending.get(msg.id);
                            pending.delete(msg.id);
                            if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
                        }
                    } catch (e) { /* 忽略非 JSON */ }
                }
            }
        }

        sock.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (!handshakeDone) {
                const idx = buf.indexOf('\r\n\r\n');
                if (idx === -1) return;
                const head = buf.slice(0, idx).toString();
                if (!/101/.test(head)) { reject(new Error('WS 握手失败：' + head)); return; }
                buf = buf.slice(idx + 4);
                handshakeDone = true;
                resolve({ call, close: () => sock.destroy() });
            }
            if (handshakeDone) handleFrames();
        });

        sock.on('error', reject);
        setTimeout(() => { if (!handshakeDone) reject(new Error('WS 连接超时')); }, 8000);
    });
}

(async function main() {
    const verbose = process.argv.includes('--verbose');
    const chrome = findChrome();
    if (!chrome) {
        console.error('找不到 Chrome / Edge，无法运行浏览器冒烟测试。');
        process.exit(2);
    }

    const profile = path.join(os.tmpdir(), 'eagle-vp-smoke-' + Date.now());
    const proc = spawn(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--mute-audio',
        '--remote-debugging-port=' + PORT,
        '--user-data-dir=' + profile,
        'about:blank'
    ], { stdio: 'ignore', detached: false });

    let client = null;
    try {
        // 等 DevTools 端口就绪
        let version = null;
        for (let i = 0; i < 40; i++) {
            try { version = await httpGetJSON('http://127.0.0.1:' + PORT + '/json/version'); break; }
            catch (e) { await sleep(250); }
        }
        if (!version) throw new Error('Chrome DevTools 端口未就绪');

        const pages = await httpGetJSON('http://127.0.0.1:' + PORT + '/json/list');
        const page = pages.find((p) => p.type === 'page') || pages[0];
        if (!page) throw new Error('没有可用页面');

        client = await makeClient(page.webSocketDebuggerUrl);
        await client.call('Page.enable');
        await client.call('Runtime.enable');

        await client.call('Page.navigate', { url: PAGE_URL });
        // 等页面脚本就绪（POCTest 出现且 player.js 已执行）
        let ready = false;
        for (let i = 0; i < 40; i++) {
            await sleep(200);
            try {
                const r = await client.call('Runtime.evaluate', {
                    expression: '!!(window.POCTest && window.POCTest.runKeyboardSmokeTest && document.getElementById("video"))',
                    returnByValue: true
                });
                if (r && r.result && r.result.value === true) { ready = true; break; }
            } catch (e) { /* 页面还没就绪 */ }
        }
        if (!ready) throw new Error('页面脚本未就绪（POCTest / video 元素缺失）');

        const evalRes = await client.call('Runtime.evaluate', {
            expression: 'window.POCTest.runKeyboardSmokeTest()',
            awaitPromise: true,
            returnByValue: true
        });

        if (evalRes.exceptionDetails) {
            throw new Error('测试脚本抛错：' + JSON.stringify(evalRes.exceptionDetails).slice(0, 500));
        }

        const report = evalRes.result.value;
        const line = '─'.repeat(64);
        console.log(line);
        console.log('键盘交互冒烟测试（无头 Chrome）');
        console.log(line);
        report.results.forEach((r) => {
            console.log((r.pass ? '  ✔ ' : '  ✘ ') + r.name + (r.pass && !verbose ? '' : '  —— ' + r.detail));
        });
        console.log(line);
        console.log(report.failed === 0
            ? '结论：全部 ' + report.total + ' 项通过'
            : '结论：' + report.failed + ' / ' + report.total + ' 项失败');
        process.exitCode = report.failed === 0 ? 0 : 1;
    } catch (err) {
        console.error('冒烟测试失败：' + err.message);
        process.exitCode = 3;
    } finally {
        if (client) client.close();
        try { proc.kill(); } catch (e) { /* ignore */ }
        await sleep(400);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
})();
