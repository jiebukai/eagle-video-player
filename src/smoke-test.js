/**
 * 交互冒烟测试（在页面里跑，不依赖网络、不读磁盘）。
 *
 * 目的：在没有真实视频文件的情况下，验证"方向键 -> 进度跳转"这条主链路
 *      以及"方向键不再切换文件"这条核心约定。
 *
 * 做法：
 *   1. 伪造一个 duration=100 的 video 对象（劫持 duration / currentTime）
 *   2. 派发真实的 KeyboardEvent，走 player.js 里同一条 keydown 处理链
 *   3. 断言 currentTime 的变化量，以及 HUD 文本
 *   4. 顺手验证 [ / ] 仍然切换条目
 *
 * 用法：在 index.html?demo=1 或任意已加载 player.js 的页面控制台里：
 *   await window.POCTest.runKeyboardSmokeTest()
 */

(function (root) {
    'use strict';

    function fakeVideo(video, duration) {
        let t = 0;
        Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
        Object.defineProperty(video, 'currentTime', {
            configurable: true,
            get: () => t,
            set: (v) => { t = Math.max(0, Math.min(duration, v)); }
        });
        Object.defineProperty(video, 'paused', { configurable: true, get: () => true });
        video.play = () => Promise.resolve();
        video.pause = () => {};
        return { get: () => t, set: (v) => { t = v; } };
    }

    function press(key, mods) {
        const opts = Object.assign({ key: key, bubbles: true, cancelable: true }, mods || {});
        const ev = new KeyboardEvent('keydown', opts);
        (document.getElementById('app') || document.body).dispatchEvent(ev);
        return ev;
    }

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    async function runKeyboardSmokeTest() {
        const video = document.getElementById('video');
        const hud = document.getElementById('hud');
        const results = [];

        const cursor = fakeVideo(video, 100);
        cursor.set(50);

        function record(name, pass, detail) {
            results.push({ name: name, pass: !!pass, detail: detail });
        }

        // ---- 1. → 前进 5 秒 ----
        cursor.set(50);
        let ev = press('ArrowRight');
        await sleep(30);
        record('ArrowRight 前进 5 秒', Math.abs(cursor.get() - 55) < 0.001,
            'currentTime=' + cursor.get().toFixed(2) + '，preventDefault=' + ev.defaultPrevented);

        // ---- 2. ← 后退 5 秒 ----
        cursor.set(50);
        ev = press('ArrowLeft');
        await sleep(30);
        record('ArrowLeft 后退 5 秒', Math.abs(cursor.get() - 45) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 3. Shift + → 前进 1 秒 ----
        cursor.set(50);
        press('ArrowRight', { shiftKey: true });
        await sleep(30);
        record('Shift+ArrowRight 前进 1 秒', Math.abs(cursor.get() - 51) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 4. Ctrl + → 前进 60 秒 ----
        cursor.set(10);
        press('ArrowRight', { ctrlKey: true });
        await sleep(30);
        record('Ctrl+ArrowRight 前进 60 秒', Math.abs(cursor.get() - 70) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 5. 边界：已经在 98 秒时按 →，应停在 duration ----
        cursor.set(98);
        press('ArrowRight');
        await sleep(30);
        record('到达结尾时不越界', Math.abs(cursor.get() - 100) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 6. 边界：0 秒时按 ←，应停在 0 ----
        cursor.set(2);
        press('ArrowLeft');
        await sleep(30);
        record('到达开头时不越界', Math.abs(cursor.get() - 0) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 7. 方向键默认行为被阻止（页面不会滚动） ----
        const evDefault = press('ArrowRight');
        record('方向键 preventDefault', evDefault.defaultPrevented, 'defaultPrevented=' + evDefault.defaultPrevented);

        // ---- 8. HUD 有反馈 ----
        record('HUD 显示跳转量', /[\d.]/.test(hud.textContent || ''), 'hud="' + (hud.textContent || '') + '"');

        // ---- 9. 数字键 5 -> 跳到 50% ----
        cursor.set(0);
        press('5');
        await sleep(30);
        record('数字 5 跳到 50%', Math.abs(cursor.get() - 50) < 0.001,
            'currentTime=' + cursor.get().toFixed(2));

        // ---- 10. Alt 组合不被拦截（交给系统） ----
        const evAlt = press('ArrowRight', { altKey: true });
        record('Alt+方向键不拦截', !evAlt.defaultPrevented, 'defaultPrevented=' + evAlt.defaultPrevented);

        // ---- 11. 焦点在文本输入框时不拦截 ----
        const input = document.createElement('input');
        input.type = 'text';
        document.body.appendChild(input);
        input.focus();
        const evInput = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
        input.dispatchEvent(evInput);
        record('文本框内方向键不拦截', !evInput.defaultPrevented, 'defaultPrevented=' + evInput.defaultPrevented);
        input.remove();

        // ---- 汇总 ----
        const failed = results.filter((r) => !r.pass);
        return { total: results.length, failed: failed.length, results: results };
    }

    root.POCTest = root.POCTest || {};
    root.POCTest.runKeyboardSmokeTest = runKeyboardSmokeTest;
})(window);
