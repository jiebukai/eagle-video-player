// ============================================================
// Eagle 视频播放器插件 · 播放列表与元数据
// ============================================================
// 职责：
//   1. 通过 Eagle 本地 REST API (/api/item/list) 拉取当前素材库的视频列表
//   2. 读取每个条目的 metadata.json，补齐 API 列表里没有的字段（duration / btime）
//   3. 复刻主程序排序器（sortData）的行为，让播放顺序与 Eagle 界面一致
//
// 依赖：Node 环境（插件窗口 nodeIntegration=true，require('fs') 可用）
// ============================================================

(function (root) {
    'use strict';

    // Node 模块在浏览器里直接打开 index.html 调试时不存在，这里做无害降级，
    // 让页面至少能渲染出来（真实运行环境 Eagle 插件窗口 nodeIntegration=true）。
    let fs = null;
    let path = null;
    try {
        if (typeof require === 'function') {
            fs = require('fs');
            path = require('path');
        }
    } catch (e) { /* 浏览器调试 */ }

    function hasNode() {
        return !!fs;
    }
    // 插件播放器能解码的容器格式。
    // 注意：Eagle 主程序额外支持 mkv/avi/wmv/mpg 等，但那些是它自己重构建的
    // 视频管线，插件的 <video> 只有 Chromium 内置解码器，无法复用。
    const PLAYABLE_EXTS = ['mp4', 'mov', 'm4v', 'webm'];

    // 主程序 VIDEO_TYPES 里出现、但插件大概率放不出来的格式
    const UNSUPPORTED_EXTS = ['mkv', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'flv', '3gp', 'vob', 'rmvb', 'm2ts'];

    // ---------------------------------------------------------
    // 与主程序同名同义的排序实现
    // 参考 app.bundle.js 中 $scope.sortData(data, orderBy)
    // ---------------------------------------------------------

    let collator = null;
    function getCollator() {
        if (!collator) {
            try {
                collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
            } catch (e) {
                collator = { compare: (a, b) => String(a).localeCompare(String(b)) };
            }
        }
        return collator;
    }

    /**
     * 按 Eagle 的排序语义排序（升序；调用方负责按需 reverse）。
     * @param {Array} data 条目数组
     * @param {string} orderBy 排序键，取值见下面 switch
     * @returns {Array} 新数组
     */
    function sortData(data, orderBy) {
        const clone = data.slice();
        switch (orderBy) {
            case 'NAME':
                clone.sort((a, b) => getCollator().compare(a.name || '', b.name || ''));
                break;
            case 'EXT':
                clone.sort((a, b) => getCollator().compare(a.ext || '', b.ext || ''));
                break;
            case 'RESOLUTION':
                clone.sort((a, b) => (a.width * a.height) - (b.width * b.height));
                break;
            case 'FILESIZE':
                clone.sort((a, b) => (parseInt(a.size, 10) || 0) - (parseInt(b.size, 10) || 0));
                break;
            case 'RATING':
                clone.sort((a, b) => (parseInt(a.star, 10) || 0) - (parseInt(b.star, 10) || 0));
                break;
            case 'DURATION':
                clone.sort((a, b) => (parseInt(a.duration, 10) || 0) - (parseInt(b.duration, 10) || 0));
                break;
            case 'BTIME':
                clone.sort((a, b) => (b.btime || b.modificationTime || 0) - (a.btime || a.modificationTime || 0));
                break;
            case 'MTIME':
                clone.sort((a, b) => (b.mtime || b.modificationTime || 0) - (a.mtime || a.modificationTime || 0));
                break;
            case 'MANUAL': {
                // 手动排序依赖 item.order[folderId]，插件场景下按修改时间降级处理
                clone.sort((a, b) => (b.modificationTime || b.mtime || 0) - (a.modificationTime || a.mtime || 0));
                break;
            }
            case 'RANDOM': {
                for (let i = clone.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    const t = clone[i];
                    clone[i] = clone[j];
                    clone[j] = t;
                }
                break;
            }
            case 'CREATEDATE':
            case 'IMPORT':
            default:
                clone.sort((a, b) => {
                    const am = a.modificationTime || a.mtime || 0;
                    const bm = b.modificationTime || b.mtime || 0;
                    return bm - am;
                });
        }
        return clone;
    }

    // ---------------------------------------------------------
    // 本地 REST API
    // ---------------------------------------------------------

    const API_BASE = 'http://localhost:41595';

    /**
     * 调用 Eagle 本地 API。
     * 注意：Eagle 只接受 Host 为 localhost:41595 / 127.0.0.1:41595 / 0.0.0.0:41595
     * 的请求，所以这里必须用 localhost 字面量，不能用 127.0.0.1。
     */
    async function callAPI(pathname, { method = 'GET', query = {}, body = null } = {}) {
        const params = new URLSearchParams();
        Object.keys(query).forEach((k) => {
            const v = query[k];
            if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
        });
        const qs = params.toString();
        const url = API_BASE + pathname + (qs ? '?' + qs : '');

        const init = { method, headers: { Accept: 'application/json' } };
        if (body) {
            init.headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }

        const res = await fetch(url, init);
        const text = await res.text();
        let json;
        try {
            json = JSON.parse(text);
        } catch (e) {
            throw new Error('本地 API 返回了非 JSON 内容（HTTP ' + res.status + '）：' + text.slice(0, 200));
        }
        if (json && json.status === 'error') {
            throw new Error(json.message || ('本地 API 错误：' + text.slice(0, 200)));
        }
        return json && Object.prototype.hasOwnProperty.call(json, 'data') ? json.data : json;
    }

    /** 探测本地 API 是否可用 */
    async function probeAPI() {
        try {
            const info = await callAPI('/api/application/info');
            return { ok: true, info };
        } catch (err) {
            return { ok: false, error: err };
        }
    }

    // ---------------------------------------------------------
    // 素材库与文件夹
    // ---------------------------------------------------------

    /** 从 Eagle 注入的全局变量取当前素材库路径 */
    function getLibraryPath() {
        try {
            if (global.eagle && global.eagle.library && global.eagle.library.path) {
                return global.eagle.library.path;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    /** 读取素材库 metadata.json，拿到文件夹树与智能文件夹 */
    function readLibraryMetadata(libraryPath) {
        const file = path.join(libraryPath, 'metadata.json');
        if (!fs.existsSync(file)) return { folders: [], smartFolders: [] };
        try {
            const raw = fs.readFileSync(file, 'utf8');
            const data = JSON.parse(raw);
            return {
                folders: Array.isArray(data.folders) ? data.folders : [],
                smartFolders: Array.isArray(data.smartFolders) ? data.smartFolders : []
            };
        } catch (e) {
            return { folders: [], smartFolders: [] };
        }
    }

    /** 把文件夹树拍平，便于查找 */
    function flattenFolders(tree, out = [], parent = null) {
        (tree || []).forEach((folder) => {
            out.push({
                id: folder.id,
                name: folder.name,
                parent: parent ? parent.id : null,
                orderBy: folder.orderBy || null,
                sortIncrease: folder.sortIncrease !== false,
                depth: parent ? parent.depth + 1 : 0
            });
            if (Array.isArray(folder.children) && folder.children.length) {
                flattenFolders(folder.children, out, {
                    id: folder.id,
                    depth: parent ? parent.depth + 1 : 0
                });
            }
        });
        return out;
    }

    function findFolder(flatFolders, folderId) {
        if (!folderId) return null;
        return flatFolders.find((f) => f.id === folderId) || null;
    }

    // ---------------------------------------------------------
    // 条目元数据补齐
    // ---------------------------------------------------------

    /** 条目信息目录：<library>/images/<id>.info */
    function itemInfoDir(libraryPath, itemId) {
        return path.join(libraryPath, 'images', itemId + '.info');
    }

    /**
     * 精确拼出条目文件路径。
     * 主程序规则：<library>/images/<id>.info/<name>.<ext>
     * 但用户可能重命名过磁盘上的文件，所以找不到时回退到扫描目录取第一个同扩展名文件。
     */
    function resolveItemFile(libraryPath, item) {
        const dir = itemInfoDir(libraryPath, item.id);
        const guess = path.join(dir, item.name + '.' + item.ext);
        if (fs.existsSync(guess)) return guess;

        try {
            const files = fs.readdirSync(dir);
            const hit = files.find((f) => {
                return path.extname(f).toLowerCase() === '.' + String(item.ext).toLowerCase();
            });
            if (hit) return path.join(dir, hit);
        } catch (e) { /* ignore */ }
        return guess; // 交给 <video> 抛错，由上层提示
    }

    /** 读取只存在于磁盘元数据里的字段（duration / btime / mtime） */
    function readItemMeta(libraryPath, itemId) {
        const file = path.join(itemInfoDir(libraryPath, itemId), 'metadata.json');
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (e) {
            return null;
        }
    }

    // ---------------------------------------------------------
    // 对外：构建播放列表
    // ---------------------------------------------------------

    /**
     * 拉取并构建当前素材库的播放列表。
     * @param {Object} opts
     * @param {string} [opts.folderId]  只播放某个文件夹
     * @param {string} [opts.keyword]   按文件名关键字过滤
     * @returns {Promise<{items: Array, libraryPath: string, libraryName: string, skipped: Array}>}
     */
    async function buildPlaylist(opts = {}) {
        if (!hasNode()) {
            throw new Error(
                '当前是浏览器调试模式，Node 能力不可用（fs / path 缺失）。' +
                '请在 Eagle 里运行插件，或改用 POCTest.buildPlaylistFromFixture() 做离线演示。'
            );
        }
        const libraryPath = getLibraryPath();
        if (!libraryPath) {
            throw new Error('拿不到素材库路径。请确认插件是从 Eagle 内启动的。');
        }
        const progress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};

        const query = {};
        if (opts.folderId) query.folders = opts.folderId;
        if (opts.keyword) query.keyword = opts.keyword;

        // /api/item/list 默认最多返回 200 条，用 limit + offset 分页累加。
        const LIMIT = 200;
        let offset = 0;
        let all = [];
        for (let page = 0; page < 50; page++) { // 上限 10000 条，防止死循环
            progress(page === 0 ? '正在读取素材列表…' : '正在读取素材列表… 已读取 ' + all.length + ' 条');
            const chunk = await callAPI('/api/item/list', {
                query: Object.assign({}, query, { limit: LIMIT, offset })
            });
            const list = Array.isArray(chunk) ? chunk : [];
            all = all.concat(list);
            if (list.length < LIMIT) break;
            offset += 1;
        }

        const videos = [];
        const skipped = [];
        const total = all.length;

        all.forEach((raw, i) => {
            if (i % 50 === 0) progress('正在读取视频元数据… ' + i + ' / ' + total);

            const ext = String(raw.ext || '').toLowerCase();
            const isPlayable = PLAYABLE_EXTS.indexOf(ext) !== -1;
            const isUnsupported = UNSUPPORTED_EXTS.indexOf(ext) !== -1;
            if (!isPlayable) {
                if (isUnsupported) skipped.push({ id: raw.id, name: raw.name, ext, reason: 'format' });
                return;
            }

            const meta = readItemMeta(libraryPath, raw.id) || {};
            videos.push({
                id: raw.id,
                name: raw.name,
                ext,
                size: raw.size,
                width: raw.width,
                height: raw.height,
                star: raw.star || 0,
                duration: meta.duration || 0,
                btime: meta.btime || raw.modificationTime || 0,
                mtime: meta.mtime || raw.modificationTime || 0,
                modificationTime: raw.modificationTime || meta.modificationTime || 0,
                url: raw.url || '',
                folders: raw.folders || [],
                filePath: resolveItemFile(libraryPath, raw)
            });
        });

        progress('正在排序…');

        // 排序：优先跟随文件夹自身设置的排序，否则用全局默认（新版=修改时间倒序）
        const meta = readLibraryMetadata(libraryPath);
        const flat = flattenFolders(meta.folders);
        const folder = findFolder(flat, opts.folderId);
        let ordered = videos;
        if (folder && folder.orderBy) {
            ordered = sortData(videos, folder.orderBy);
            if (folder.sortIncrease === false) ordered.reverse();
        } else {
            ordered = sortData(videos, 'CREATEDATE');
        }

        return {
            items: ordered,
            libraryPath,
            libraryName: path.basename(String(libraryPath).replace(/[\\/]+$/, '')).replace('.library', ''),
            folders: flat,
            skipped
        };
    }

    // ---------------------------------------------------------
    // 对外：文件 URL 与工具
    // ---------------------------------------------------------

    function toFileURL(absPath) {
        const url = require('url');
        return url.pathToFileURL(absPath).href;
    }

    function exists(absPath) {
        try {
            return !!absPath && fs.existsSync(absPath);
        } catch (e) {
            return false;
        }
    }

    /** 秒 -> mm:ss 或 h:mm:ss */
    function formatTime(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const ss = s % 60;
        const pad = (n) => (n < 10 ? '0' + n : String(n));
        return h > 0 ? h + ':' + pad(m) + ':' + pad(ss) : pad(m) + ':' + pad(ss);
    }

    root.EaglePlaylist = {
        hasNode,
        PLAYABLE_EXTS,
        UNSUPPORTED_EXTS,
        callAPI,
        probeAPI,
        getLibraryPath,
        readLibraryMetadata,
        flattenFolders,
        findFolder,
        resolveItemFile,
        readItemMeta,
        buildPlaylist,
        sortData,
        toFileURL,
        exists,
        formatTime
    };
})(typeof window !== 'undefined' ? window : globalThis);
