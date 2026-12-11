/**
 * 开发期"假数据"驱动：让播放在浏览器 / Eagle 里都能立刻跑起来，
 * 不需要真的装素材库、也不依赖 Eagle 本地 API。
 *
 * 用法：
 *   在 index.html 的 <script src="./src/player.js"> 之后，插入：
 *       <script src="./src/demo-data.js"></script>
 *   打开页面即可看到可拖动的进度条和按键 HUD（画面是黑帧，因为用的是生成的占位视频）。
 *
 * 生成方式：用 MediaRecorder 把 canvas 录成 webm，再当 blob URL 喂给 <video>，
 * 因此完全离线、零依赖，也不需要在磁盘上放示例视频文件。
 */

(function (root) {
    'use strict';

    const PLAYLIST = [
        { id: 'demo-1', name: '示例片段 A', ext: 'webm', width: 1280, height: 720, size: 0, duration: 12, label: 'A' },
        { id: 'demo-2', name: '示例片段 B', ext: 'webm', width: 1920, height: 1080, size: 0, duration: 20, label: 'B' },
        { id: 'demo-3', name: '示例片段 C', ext: 'webm', width: 640, height: 360, size: 0, duration: 30, label: 'C' }
    ];

    /**
     * 录一段带秒数读数的占位视频。
     * @param {number} seconds 时长（秒）
     * @param {string} label 左上角文字
     * @returns {Promise<string>} blob URL
     */
    function recordPlaceholder(seconds, label) {
        return new Promise((resolve, reject) => {
            const W = 640;
            const H = 360;
            const canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            const ctx = canvas.getContext('2d');

            let raf = null;
            let frame = 0;
            const started = performance.now();

            function draw() {
                const t = (performance.now() - started) / 1000;
                // 背景：随时间缓慢变色的渐变
                const hue = (t * 12) % 360;
                const g = ctx.createLinearGradient(0, 0, W, H);
                g.addColorStop(0, 'hsl(' + hue + ', 45%, 18%)');
                g.addColorStop(1, 'hsl(' + ((hue + 60) % 360) + ', 45%, 10%)');
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, W, H);

                // 大号秒数读数
                ctx.fillStyle = 'rgba(255,255,255,0.92)';
                ctx.font = 'bold 96px "Segoe UI", sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(t.toFixed(1), W / 2, H / 2);

                // 标签
                ctx.font = 'bold 28px "Segoe UI", sans-serif';
                ctx.fillStyle = 'rgba(120,170,255,0.9)';
                ctx.fillText('EAGLE 视频播放器 · 片段 ' + label, W / 2, 60);

                // 底部进度
                ctx.fillStyle = 'rgba(255,255,255,0.18)';
                ctx.fillRect(40, H - 40, W - 80, 6);
                ctx.fillStyle = '#4f8cff';
                ctx.fillRect(40, H - 40, (W - 80) * Math.min(t / seconds, 1), 6);

                frame++;
                if (t < seconds) raf = requestAnimationFrame(draw);
            }
            draw();

            const stream = canvas.captureStream(30);
            const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
            const chunks = [];
            rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
            rec.onstop = () => {
                if (raf) cancelAnimationFrame(raf);
                const blob = new Blob(chunks, { type: 'video/webm' });
                resolve(URL.createObjectURL(blob));
            };
            rec.onerror = (e) => reject(e.error || new Error('MediaRecorder 失败'));

            rec.start();
            setTimeout(() => rec.stop(), seconds * 1000);
        });
    }

    /**
     * 构造一份与 EaglePlaylist.buildPlaylist 同形状的返回值。
     * 调用方（player.js）只依赖 items / skipped 两个字段。
     */
    async function buildPlaylistFromDemo(onProgress) {
        const progress = typeof onProgress === 'function' ? onProgress : function () {};
        const items = [];
        for (let i = 0; i < PLAYLIST.length; i++) {
            const spec = PLAYLIST[i];
            progress('正在生成占位视频 ' + (i + 1) + ' / ' + PLAYLIST.length + '（' + spec.duration + ' 秒）…');
            const url = await recordPlaceholder(spec.duration, spec.label);
            items.push({
                id: spec.id,
                name: spec.name,
                ext: spec.ext,
                width: spec.width,
                height: spec.height,
                size: 0,
                duration: spec.duration,
                filePath: null,
                blobURL: url,
                folders: []
            });
        }
        return { items: items, skipped: [], libraryPath: '(demo)', libraryName: '(demo)', folders: [] };
    }

    root.POCTest = { buildPlaylistFromDemo: buildPlaylistFromDemo, PLAYLIST: PLAYLIST };
})(window);
