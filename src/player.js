// ============================================================
// Eagle 视频播放器插件 · 主逻辑
// ============================================================
// 设计要点：
//   1. 键盘事件绑在 window 的捕获阶段并 stopPropagation，
//      确保方向键只做进度跳转，不会被任何祖先读成"切换条目"。
//   2. 所有动作集中在 ACTIONS 表，按键 -> 动作 -> 执行。
//   3. 鼠标静止 2.5 秒后控制栏淡出，移动即恢复。
//   4. 播放列表在右侧独立面板，可 Tab 折叠；切换视频只走 [ ] / 点击。
// ============================================================

(function () {
    'use strict';

    // ---------------- i18n（有则用，无则回退中文） ----------------
    function t(key, fallback) {
        try {
            if (window.i18next && typeof window.i18next.t === 'function') {
                const v = window.i18next.t('player.' + key);
                if (typeof v === 'string' && v && v !== 'player.' + key) return v;
            }
        } catch (e) { /* ignore */ }
        return fallback;
    }

    // ---------------- DOM ----------------
    const el = {
        app: document.getElementById('app'),
        workspace: document.getElementById('workspace'),
        videoPane: document.getElementById('video-pane'),
        video: document.getElementById('video'),
        loading: document.getElementById('loading'),
        loadingSub: document.getElementById('loading-sub'),
        empty: document.getElementById('empty'),
        emptyTitle: document.getElementById('empty-title'),
        emptyHint: document.getElementById('empty-hint'),
        btnRetry: document.getElementById('btn-retry'),
        toast: document.getElementById('toast'),
        hud: document.getElementById('hud'),

        topbar: document.getElementById('topbar'),
        title: document.getElementById('title'),
        subtitle: document.getElementById('subtitle'),
        btnClose: document.getElementById('btn-close'),

        playlistPane: document.getElementById('playlist-pane'),
        playlist: document.getElementById('playlist'),
        playlistCount: document.getElementById('playlist-count'),
        playlistEmpty: document.getElementById('playlist-empty'),
        btnPlaylistHide: document.getElementById('btn-playlist-hide'),
        btnPlaylistToggle: document.getElementById('btn-playlist-toggle'),

        bottombar: document.getElementById('bottombar'),
        progress: document.getElementById('progress'),
        progressBuffer: document.getElementById('progress-buffer'),
        progressPlayed: document.getElementById('progress-played'),
        progressThumb: document.getElementById('progress-thumb'),
        timeCurrent: document.getElementById('time-current'),
        timeTotal: document.getElementById('time-total'),
        counter: document.getElementById('counter'),

        btnPrev: document.getElementById('btn-prev'),
        btnPlay: document.getElementById('btn-play'),
        iconPlay: document.getElementById('icon-play'),
        iconPause: document.getElementById('icon-pause'),
        btnNext: document.getElementById('btn-next'),

        btnMute: document.getElementById('btn-mute'),
        iconVolHigh: document.getElementById('icon-vol-high'),
        iconVolLow: document.getElementById('icon-vol-low'),
        iconVolMute: document.getElementById('icon-vol-mute'),
        volume: document.getElementById('volume'),

        btnRateMinus: document.getElementById('btn-rate-minus'),
        btnRatePlus: document.getElementById('btn-rate-plus'),
        rate: document.getElementById('rate'),

        btnLoop: document.getElementById('btn-loop'),
        btnHelp: document.getElementById('btn-help'),
        btnFullscreen: document.getElementById('btn-fullscreen'),
        iconFsEnter: document.getElementById('icon-fs-enter'),
        iconFsExit: document.getElementById('icon-fs-exit'),

        help: document.getElementById('help'),
        btnHelpClose: document.getElementById('btn-help-close')
    };

    const video = el.video;

    // ---------------- 状态 ----------------
    const state = {
        items: [],
        index: -1,
        skipped: [],
        source: null,
        loop: false,
        helpVisible: false,
        playlistVisible: true,
        isFullScreen: false,
        hudTimer: null,
        idleTimer: null,
        dragging: false,
        // 默认步长（秒）
        SEEK_STEP: 5,
        SEEK_STEP_SMALL: 1,
        SEEK_STEP_LARGE: 60
    };

    const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];

    // ---------------- 小工具 ----------------
    // 当前时间往下取整（播放中 19.96s 显示 00:19 符合播放器惯例），
    // 总时长与列表里的时长往上四舍五入（19.96s 显示 00:20，与 PotPlayer 一致）。
    function formatTime(sec, round) {
        const fn = window.EaglePlaylist && window.EaglePlaylist.formatTime;
        if (typeof fn === 'function' && !round) return fn(sec);
        const raw = Math.max(0, Number(sec) || 0);
        const s = round ? Math.round(raw) : Math.floor(raw);
        const m = Math.floor(s / 60);
        const r = s % 60;
        return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
    }

    function toast(message, ms) {
        el.toast.textContent = message;
        el.toast.classList.add('show');
        clearTimeout(toast._timer);
        toast._timer = setTimeout(() => el.toast.classList.remove('show'), ms || 4000);
    }

    function hud(text, ms) {
        el.hud.textContent = text;
        el.hud.classList.remove('hidden');
        clearTimeout(state.hudTimer);
        state.hudTimer = setTimeout(() => el.hud.classList.add('hidden'), ms || 700);
    }

    function clamp(v, min, max) {
        return Math.min(max, Math.max(min, v));
    }

    /** 把 0.25 / 1 / 1.5 这类数字格式化成 "0.25×/1×/1.5×" */
    function formatRate(rate) {
        const text = Number.isInteger(rate) ? String(rate) : String(parseFloat(rate.toFixed(2)));
        return text + '×';
    }

    function show(el_, on) {
        if (!el_) return;
        el_.classList.toggle('hidden', !on);
    }

    function setLoadingSub(text) {
        if (el.loadingSub) el.loadingSub.textContent = text || '';
    }

    function showEmpty(title, hint) {
        el.empty.classList.remove('hidden');
        if (el.emptyTitle && title) el.emptyTitle.textContent = title;
        if (el.emptyHint && hint) el.emptyHint.textContent = hint;
        document.body.classList.add('empty-mode');
        el.app.classList.add('empty-mode');
    }

    // ---------------- 播放列表渲染 ----------------
    function itemMetaText(item) {
        const bits = [];
        if (item.duration) bits.push(formatTime(item.duration, true));
        if (item.width && item.height) bits.push(item.width + '×' + item.height);
        else if (item.size) bits.push((item.size / 1024 / 1024).toFixed(1) + ' MB');
        return bits.join('  ·  ');
    }

    function renderPlaylist() {
        const n = state.items.length;
        if (el.playlistCount) el.playlistCount.textContent = String(n);

        if (!n) {
            el.playlist.innerHTML = '';
            show(el.playlistEmpty, true);
            return;
        }
        show(el.playlistEmpty, false);

        const frag = document.createDocumentFragment();
        state.items.forEach((item, i) => {
            const row = document.createElement('div');
            row.className = 'pl-item' + (item.bad ? ' bad' : '');
            row.dataset.index = String(i);
            row.title = item.filePath || item.name;

            const idx = document.createElement('div');
            idx.className = 'pl-index';
            idx.textContent = String(i + 1);

            const body = document.createElement('div');
            body.className = 'pl-body';

            const name = document.createElement('div');
            name.className = 'pl-name' + (item.bad ? ' pl-bad' : '');
            name.textContent = item.name + '.' + item.ext;

            const meta = document.createElement('div');
            meta.className = 'pl-meta';
            meta.textContent = itemMetaText(item);

            body.appendChild(name);
            body.appendChild(meta);
            row.appendChild(idx);
            row.appendChild(body);
            frag.appendChild(row);
        });

        el.playlist.innerHTML = '';
        el.playlist.appendChild(frag);
        syncPlaylistActive();
    }

    function syncPlaylistActive() {
        const rows = el.playlist.children;
        for (let i = 0; i < rows.length; i++) {
            rows[i].classList.toggle('active', i === state.index);
        }
        scrollToActive();
    }

    function scrollToActive() {
        const row = el.playlist.children[state.index];
        if (!row) return;
        const top = row.offsetTop;
        const h = row.offsetHeight;
        const viewTop = el.playlist.scrollTop;
        const viewH = el.playlist.clientHeight;
        if (top < viewTop + 8) {
            el.playlist.scrollTop = Math.max(0, top - 8);
        } else if (top + h > viewTop + viewH - 8) {
            el.playlist.scrollTop = top + h - viewH + 8;
        }
    }

    function setPlaylistVisible(on) {
        state.playlistVisible = on;
        el.app.classList.toggle('playlist-hidden', !on);
    }

    // ---------------- 图标状态 ----------------
    function setPlayIcon(playing) {
        show(el.iconPlay, !playing);
        show(el.iconPause, playing);
    }

    function syncVolumeIcon() {
        const v = video.muted ? 0 : video.volume;
        show(el.iconVolHigh, v > 0.5);
        show(el.iconVolLow, v > 0 && v <= 0.5);
        show(el.iconVolMute, v === 0);
        el.btnMute.classList.toggle('on', video.muted);
    }

    function syncFullscreenIcon() {
        const isFs = !!document.fullscreenElement || state.isFullScreen;
        show(el.iconFsEnter, !isFs);
        show(el.iconFsExit, isFs);
        el.btnFullscreen.classList.toggle('on', isFs);
    }

    function syncLoopIcon() {
        el.btnLoop.classList.toggle('on', state.loop);
    }

    // ---------------- 播放列表来源 ----------------
    async function load(options) {
        const opts = options || {};
        el.empty.classList.add('hidden');
        el.app.classList.remove('empty-mode');
        document.body.classList.remove('empty-mode');
        show(el.loading, true);
        setLoadingSub(t('loading', '正在读取播放列表…'));

        try {
            let build;
            const params = new URLSearchParams(location.search);
            if (params.has('demo') && window.POCTest) {
                setLoadingSub('演示模式：正在生成占位视频…');
                build = window.POCTest.buildPlaylistFromDemo((msg) => setLoadingSub(msg));
            } else {
                build = window.EaglePlaylist.buildPlaylist({
                    folderId: opts.folderId,
                    keyword: opts.keyword,
                    onProgress: (msg) => setLoadingSub(msg)
                });
            }
            const result = await build;
            state.items = result.items || [];
            state.skipped = result.skipped || [];
            state.source = result.source || { folderId: opts.folderId };

            show(el.loading, false);

            if (!state.items.length) {
                renderPlaylist();
                showEmpty(
                    t('empty-title', '没有找到可播放的视频'),
                    t('empty-hint', '当前范围里没有插件能解码的视频（mp4 / mov / m4v / webm）。mkv、avi、wmv 请用 Eagle 自带预览窗口播放。')
                );
                return;
            }

            renderPlaylist();

            if (state.skipped.length) {
                toast(
                    '已跳过 ' + state.skipped.length + ' 个插件不支持的格式（mkv/avi/wmv 等），' +
                    '这些仍可在 Eagle 自带预览窗口里播放。',
                    6000
                );
            }

            play(0);
        } catch (err) {
            show(el.loading, false);
            console.error('[player] load failed:', err);
            showEmpty(
                t('empty-title', '读取播放列表失败'),
                (err && err.message ? err.message : String(err)) +
                ' 请确认 Eagle 主程序正在运行；如果刚打开 Eagle，稍等几秒后点「重试」。'
            );
        }
    }

    function play(index) {
        if (!state.items.length) return;
        const n = state.items.length;
        state.index = ((index % n) + n) % n;
        const item = state.items[state.index];

        let url;
        try {
            url = item.blobURL || window.EaglePlaylist.toFileURL(item.filePath);
        } catch (e) {
            console.error('[player] build url failed:', e, item.filePath);
            toast('无法构造文件地址：' + (item.filePath || '(空)'), 8000);
            return;
        }

        video.src = url;
        video.load();

        el.title.textContent = item.name + '.' + item.ext;
        el.subtitle.textContent = [
            item.width && item.height ? item.width + '×' + item.height : null,
            item.duration ? formatTime(item.duration, true) : null,
            item.size ? (item.size / 1024 / 1024).toFixed(1) + ' MB' : null
        ].filter(Boolean).join('  ·  ');
        el.counter.textContent = (state.index + 1) + ' / ' + n;

        syncPlaylistActive();

        const p = video.play();
        if (p && p.catch) {
            p.catch(() => setPlayIcon(false));
        }

        document.title = item.name + '.' + item.ext + ' — 视频播放器';
    }

    function next() {
        if (!state.items.length) return;
        play(state.index + 1);
        hud('下一个');
    }

    function prev() {
        if (!state.items.length) return;
        play(state.index - 1);
        hud('上一个');
    }

    // ---------------- 播放控制 ----------------
    function togglePlay() {
        if (video.paused) {
            video.play().catch(() => {});
            hud('▶ 播放');
        } else {
            video.pause();
            hud('⏸ 暂停');
        }
    }

    function stop() {
        video.pause();
        video.currentTime = 0;
        hud('⏹ 停止');
    }

    /**
     * 相对跳转。
     * 连续按键时累积步长，避免"按 5 下只前进 5 秒"的困惑：
     * 500ms 内的连续按键会累加到同一次跳转上，并显示累计秒数。
     */
    function seekRelative(seconds) {
        if (!isFinite(video.duration)) return;
        clearTimeout(state.seekAccumulatorTimer);
        state.seekAccumulator = seconds;
        state.seekAccumulatorTimer = setTimeout(() => { state.seekAccumulator = 0; }, 500);

        const before = video.currentTime || 0;
        const target = clamp(before + seconds, 0, video.duration);
        const actual = target - before;
        video.currentTime = target;

        const sign = actual >= 0 ? '+' : '−';
        hud(sign + Math.abs(actual).toFixed(actual % 1 === 0 ? 0 : 1) + ' 秒', 500);
        updateProgress();
    }

    /** 绝对跳转到百分比位置 */
    function seekTo(ratio) {
        if (!isFinite(video.duration)) return;
        const target = clamp(video.duration * ratio, 0, video.duration);
        video.currentTime = target;
        hud(Math.round(ratio * 100) + '%', 500);
        updateProgress();
    }

    function setVolume(delta) {
        const v = clamp(video.volume + delta, 0, 1);
        video.volume = v;
        video.muted = v === 0;
        el.volume.value = String(v);
        syncVolumeIcon();
        hud('音量 ' + Math.round(v * 100) + '%', 500);
    }

    function toggleMute() {
        video.muted = !video.muted;
        syncVolumeIcon();
        hud(video.muted ? '🔇 静音' : '🔊 取消静音', 600);
    }

    function changeRate(dir) {
        const cur = video.playbackRate || 1;
        let idx = RATES.indexOf(cur);
        if (idx === -1) idx = RATES.indexOf(1);
        idx = clamp(idx + dir, 0, RATES.length - 1);
        video.playbackRate = RATES[idx];
        el.rate.textContent = formatRate(RATES[idx]);
        hud('倍速 ' + formatRate(RATES[idx]), 600);
        try { localStorage.setItem('eagle-video-player.rate', String(RATES[idx])); } catch (e) { /* ignore */ }
    }

    function toggleLoop() {
        state.loop = !state.loop;
        syncLoopIcon();
        hud(state.loop ? '🔁 循环开' : '循环关', 600);
    }

    /**
     * 全屏。
     * 注意：eagle.window.isFullScreen() 返回的是 Promise，绝不能直接取反 ——
     * 旧代码 `setFullScreen(!isFullScreen())` 里 `!Promise` 恒为 false，
     * 于是永远只调用 setFullScreen(false)，表现为"按全屏没反应"。
     * 三级兜底：setFullScreen -> maximize -> DOM fullscreen。
     */
    async function toggleFullscreen() {
        const ew = window.eagle && window.eagle.window;

        // 一级：官方全屏 API
        if (ew && typeof ew.setFullScreen === 'function') {
            try {
                let isFs = state.isFullScreen;
                if (typeof ew.isFullScreen === 'function') {
                    isFs = await ew.isFullScreen();
                }
                await ew.setFullScreen(!isFs);
                state.isFullScreen = !isFs;
                syncFullscreenIcon();
                wake();
                return;
            } catch (e) {
                console.error('[player] eagle setFullScreen failed, falling back:', e);
            }
        }

        // 二级：窗口最大化/还原（部分 Eagle 版本只暴露这两个）
        if (ew && typeof ew.maximize === 'function' && typeof ew.unmaximize === 'function') {
            try {
                const isMax = typeof ew.isMaximized === 'function' ? await ew.isMaximized() : state.isFullScreen;
                if (isMax) {
                    await ew.unmaximize();
                    state.isFullScreen = false;
                } else {
                    await ew.maximize();
                    state.isFullScreen = true;
                }
                syncFullscreenIcon();
                wake();
                return;
            } catch (e) {
                console.error('[player] eagle maximize failed, falling back:', e);
            }
        }

        // 三级：浏览器 DOM 全屏
        try {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
            } else {
                await (el.videoPane || el.app).requestFullscreen();
            }
        } catch (e) {
            console.error('[player] dom fullscreen failed:', e);
            toast('全屏切换失败：当前 Eagle 版本没有可用的全屏 API。可以先把窗口最大化（双击标题栏）凑合。', 6000);
        }
        syncFullscreenIcon();
        wake();
    }

    async function isFullscreenNow() {
        const ew = window.eagle && window.eagle.window;
        if (ew && typeof ew.isFullScreen === 'function') {
            try { return await ew.isFullScreen(); } catch (e) { /* ignore */ }
        }
        return !!document.fullscreenElement;
    }

    async function exitFullscreen() {
        const ew = window.eagle && window.eagle.window;
        if (ew && typeof ew.setFullScreen === 'function') {
            try {
                await ew.setFullScreen(false);
                state.isFullScreen = false;
                syncFullscreenIcon();
                return;
            } catch (e) { /* ignore */ }
        }
        if (ew && typeof ew.unmaximize === 'function' && state.isFullScreen) {
            try { await ew.unmaximize(); } catch (e) { /* ignore */ }
        }
        if (document.fullscreenElement) {
            try { await document.exitFullscreen(); } catch (e) { /* ignore */ }
        }
        state.isFullScreen = false;
        syncFullscreenIcon();
    }

    function toggleHelp() {
        state.helpVisible = !state.helpVisible;
        show(el.help, state.helpVisible);
        if (state.helpVisible) wake();
    }

    function togglePlaylist() {
        setPlaylistVisible(!state.playlistVisible);
        hud(state.playlistVisible ? '播放列表已显示' : '播放列表已隐藏', 600);
    }

    function closeWindow() {
        try {
            if (window.eagle && window.eagle.window && window.eagle.window.close) {
                window.eagle.window.close();
                return;
            }
        } catch (e) { /* ignore */ }
        window.close();
    }

    // ---------------- 进度条 ----------------
    function updateProgress() {
        const d = video.duration;
        if (!isFinite(d) || d <= 0) {
            el.progressPlayed.style.width = '0%';
            el.progressThumb.style.left = '0%';
            el.timeCurrent.textContent = '00:00';
            el.timeTotal.textContent = '00:00';
            return;
        }
        const pct = (video.currentTime / d) * 100;
        el.progressPlayed.style.width = pct + '%';
        el.progressThumb.style.left = pct + '%';
        el.timeCurrent.textContent = formatTime(video.currentTime);
        el.timeTotal.textContent = formatTime(d, true);

        try {
            if (video.buffered.length) {
                const end = video.buffered.end(video.buffered.length - 1);
                el.progressBuffer.style.width = clamp((end / d) * 100, 0, 100) + '%';
            }
        } catch (e) { /* ignore */ }
    }

    function progressRatioFromEvent(ev) {
        const rect = el.progress.getBoundingClientRect();
        const x = clamp(ev.clientX - rect.left, 0, rect.width);
        return rect.width ? x / rect.width : 0;
    }

    el.progress.addEventListener('pointerdown', (ev) => {
        state.dragging = true;
        el.progress.setPointerCapture(ev.pointerId);
        seekTo(progressRatioFromEvent(ev));
    });

    el.progress.addEventListener('pointermove', (ev) => {
        if (!state.dragging || !isFinite(video.duration)) return;
        video.currentTime = clamp(video.duration * progressRatioFromEvent(ev), 0, video.duration);
        updateProgress();
    });

    el.progress.addEventListener('pointerup', (ev) => {
        state.dragging = false;
        try { el.progress.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    });

    // ---------------- 鼠标静止淡出 ----------------
    function wake() {
        el.app.classList.remove('idle');
        clearTimeout(state.idleTimer);
        state.idleTimer = setTimeout(() => {
            if (!video.paused && !state.helpVisible && !state.dragging) el.app.classList.add('idle');
        }, 2500);
    }

    el.app.addEventListener('mousemove', wake);
    el.app.addEventListener('pointerdown', wake);

    // ---------------- 键盘 ----------------
    const ACTIONS = {
        togglePlay,
        next,
        prev,
        stop,
        mute: toggleMute,
        loop: toggleLoop,
        fullscreen: toggleFullscreen,
        help: toggleHelp,
        playlist: togglePlaylist,
        home: () => seekTo(0),
        end: () => seekTo(1),
        rateUp: () => changeRate(1),
        rateDown: () => changeRate(-1),
        volUp: () => setVolume(0.05),
        volDown: () => setVolume(-0.05),
        seekBack: () => seekRelative(-state.SEEK_STEP),
        seekForward: () => seekRelative(state.SEEK_STEP),
        seekBackSmall: () => seekRelative(-state.SEEK_STEP_SMALL),
        seekForwardSmall: () => seekRelative(state.SEEK_STEP_SMALL),
        seekBackLarge: () => seekRelative(-state.SEEK_STEP_LARGE),
        seekForwardLarge: () => seekRelative(state.SEEK_STEP_LARGE)
    };

    /**
     * 把 KeyboardEvent 归一化成 "Ctrl+Shift+ArrowRight" 这样的组合键串。
     * 只用 key（不用 keyCode），保证不同键盘布局下语义一致。
     * 返回 null 表示不应该被拦截（例如带 Alt 的组合交给系统）。
     */
    function comboSegments(ev) {
        const parts = [];
        if (ev.ctrlKey) parts.push('Ctrl');
        if (ev.shiftKey) parts.push('Shift');
        // Alt 组合让给系统/菜单，避免和窗口管理快捷键打架
        if (ev.altKey) return null;
        let key = ev.key;
        if (key === ' ') key = 'Space';
        if (key === 'Esc') key = 'Escape';
        if (key.length === 1) key = key.toLowerCase();
        parts.push(key);
        return parts.join('+');
    }

    const KEYMAP = {
        'Space': 'togglePlay',
        'ArrowLeft': 'seekBack',
        'ArrowRight': 'seekForward',
        'Shift+ArrowLeft': 'seekBackSmall',
        'Shift+ArrowRight': 'seekForwardSmall',
        'Ctrl+ArrowLeft': 'seekBackLarge',
        'Ctrl+ArrowRight': 'seekForwardLarge',
        'ArrowUp': 'volUp',
        'ArrowDown': 'volDown',
        '[': 'prev',
        ']': 'next',
        ',': 'prev',
        '.': 'next',
        'm': 'mute',
        'l': 'loop',
        'f': 'fullscreen',
        's': 'stop',
        'Tab': 'playlist',
        '?': 'help',
        '/': 'help',
        'Home': 'home',
        'End': 'end',
        '=': 'rateUp',
        '+': 'rateUp',
        '-': 'rateDown',
        '_': 'rateDown'
    };

    // 0-9 直接跳到 0%-90%
    function digitAction(digit) {
        return () => seekTo(digit / 10);
    }

    function shouldIgnore(ev) {
        const t_ = ev.target;
        if (!t_) return false;
        const tag = (t_.tagName || '').toUpperCase();
        if (tag === 'INPUT' && t_.type === 'range') return false; // 音量条除外
        if (tag === 'INPUT' || tag === 'TEXTAREA' || t_.isContentEditable) return true;
        return false;
    }

    function onKeyDown(ev) {
        if (ev.altKey) return;
        if (shouldIgnore(ev)) return;

        const combo = comboSegments(ev);
        if (!combo) return;

        // 数字跳转
        if (/^\d$/.test(ev.key) && !ev.ctrlKey) {
            ev.preventDefault();
            ev.stopPropagation();
            digitAction(parseInt(ev.key, 10))();
            return;
        }

        // Esc：有全屏退全屏，有帮助关帮助，否则放行
        if (combo === 'Escape') {
            if (state.helpVisible) {
                ev.preventDefault();
                ev.stopPropagation();
                toggleHelp();
                return;
            }
            isFullscreenNow().then((isFs) => {
                if (isFs) exitFullscreen();
            });
            return;
        }

        const actionName = KEYMAP[combo];
        if (!actionName) return;

        const fn = ACTIONS[actionName];
        if (!fn) return;

        ev.preventDefault();
        // 捕获阶段拦下，阻止任何祖先把方向键读成"切换条目"
        ev.stopPropagation();
        wake();
        fn();
    }

    window.addEventListener('keydown', onKeyDown, true);

    // ---------------- 鼠标手势 ----------------
    let clickTimer = null;
    el.videoPane.addEventListener('click', (ev) => {
        if (ev.target.closest('button, input, .progress, #help, #topbar')) return;
        if (clickTimer) {
            clearTimeout(clickTimer);
            clickTimer = null;
            return; // 第二次点击交给 dblclick
        }
        clickTimer = setTimeout(() => {
            clickTimer = null;
            togglePlay();
        }, 220);
    });

    el.videoPane.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('button, input, .progress, #help, #topbar')) return;
        toggleFullscreen();
    });

    // ---------------- 控件事件 ----------------
    el.btnPlay.addEventListener('click', togglePlay);
    el.btnPrev.addEventListener('click', prev);
    el.btnNext.addEventListener('click', next);
    el.btnMute.addEventListener('click', toggleMute);
    el.btnRateMinus.addEventListener('click', () => changeRate(-1));
    el.btnRatePlus.addEventListener('click', () => changeRate(1));
    el.btnLoop.addEventListener('click', toggleLoop);
    el.btnHelp.addEventListener('click', toggleHelp);
    el.btnFullscreen.addEventListener('click', toggleFullscreen);
    el.btnClose.addEventListener('click', closeWindow);
    el.btnHelpClose.addEventListener('click', toggleHelp);
    el.btnPlaylistToggle.addEventListener('click', togglePlaylist);
    el.btnPlaylistHide.addEventListener('click', () => setPlaylistVisible(false));

    el.volume.addEventListener('input', () => {
        video.volume = clamp(parseFloat(el.volume.value), 0, 1);
        video.muted = video.volume === 0;
        syncVolumeIcon();
    });

    el.playlist.addEventListener('click', (ev) => {
        const row = ev.target.closest('.pl-item');
        if (!row) return;
        const i = parseInt(row.dataset.index, 10);
        if (isFinite(i)) play(i);
    });

    // ---------------- 视频事件 ----------------
    video.addEventListener('play', () => setPlayIcon(true));
    video.addEventListener('pause', () => setPlayIcon(false));
    video.addEventListener('timeupdate', updateProgress);
    video.addEventListener('progress', updateProgress);
    video.addEventListener('durationchange', updateProgress);

    video.addEventListener('loadedmetadata', () => {
        updateProgress();
        const item = state.items[state.index];
        if (item && !item.duration && isFinite(video.duration)) {
            item.duration = video.duration;
            const row = el.playlist.children[state.index];
            if (row) {
                const meta = row.querySelector('.pl-meta');
                if (meta) meta.textContent = itemMetaText(item);
            }
        }
        syncFullscreenIcon();
    });

    video.addEventListener('ended', () => {
        if (state.loop) {
            video.currentTime = 0;
            video.play().catch(() => {});
        } else if (state.index < state.items.length - 1) {
            next();
        } else {
            setPlayIcon(false);
            hud('播放结束', 1200);
        }
    });

    video.addEventListener('error', () => {
        const item = state.items[state.index];
        const err = video.error;
        const codeText = err ? ('MEDIA_ERR_' + ({ 1: 'ABORTED', 2: 'NETWORK', 3: 'DECODE', 4: 'SRC_NOT_SUPPORTED' }[err.code] || err.code)) : '未知';

        if (item) {
            item.bad = true;
            const row = el.playlist.children[state.index];
            if (row) {
                row.classList.add('bad');
                const nameEl = row.querySelector('.pl-name');
                if (nameEl) nameEl.classList.add('pl-bad');
            }
        }

        toast(
            '无法播放「' + (item ? item.name + '.' + item.ext : '') + '」(' + codeText + ')。' +
            '插件只能解码 Chromium 支持的编码；4K/HEVC(H.265)、ProRes 等通常解不出来，' +
            '请用 Eagle 自带预览窗口或按 ] 跳到下一个。',
            9000
        );
        console.error('[player] video error', { code: err && err.code, message: err && err.message, src: video.currentSrc, filePath: item && item.filePath });

        setPlayIcon(false);
    });

    // 从原生全屏退回来时同步图标
    document.addEventListener('fullscreenchange', syncFullscreenIcon);

    // ---------------- 恢复上次设置 ----------------
    try {
        const savedRate = parseFloat(localStorage.getItem('eagle-video-player.rate'));
        if (savedRate && RATES.indexOf(savedRate) !== -1) {
            video.playbackRate = savedRate;
            el.rate.textContent = formatRate(savedRate);
        }
        if (localStorage.getItem('eagle-video-player.playlistHidden') === '1') {
            setPlaylistVisible(false);
        }
    } catch (e) { /* ignore */ }

    syncVolumeIcon();
    syncLoopIcon();
    syncFullscreenIcon();
    updateProgress();

    // ---------------- 启动 ----------------
    // plugin.args 可由 callPlugin 调用方传入，例如 { folderId: 'xxx' }
    // 没有 onPluginRun 说明是在浏览器里直接调试 index.html。
    function start(plugin) {
        const args = (plugin && plugin.args) || {};
        return load({ folderId: args.folderId, keyword: args.keyword });
    }

    if (window.eagle && window.eagle.onPluginRun) {
        window.eagle.onPluginRun(start);
    } else {
        start(null);
    }

    if (el.btnRetry) {
        el.btnRetry.addEventListener('click', () => {
            load({ folderId: state.source && state.source.folderId });
        });
    }

    // 让窗口一打开就能接收按键
    el.app.focus();
    window.focus();
})();
