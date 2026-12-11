# Eagle 视频播放控制：插件待验证清单（PoC 验证项）

> 适用：Eagle 4.0.0 Build 8（本机实测）/ Win10·Win11
> 目的：把方案里"不确定、需实测"的点收敛成可执行的验证脚本，全部通过即证明插件路线成立。

---

## 0. 验证环境与前置

1. 新建插件目录：`%APPDATA%\Eagle\Plugins\eagle-video-poc\`
2. 三个文件：`manifest.json`、`index.html`、`log.txt`（自动生成）
3. 在 Eagle 里通过 **插件 → 开发者 → 载入本地插件**（或把目录拖进插件面板）加载
4. 打开 Eagle 的 **开发者工具**（插件窗口 `Ctrl+Shift+I`），所有结论同时写入 `log.txt`，便于回传

---

## 1. manifest.json（最小骨架）

```json
{
  "id": "eagle-video-poc",
  "version": "0.1.0",
  "platform": "all",
  "arch": "all",
  "name": "Eagle Video PoC",
  "logo": "logo.png",
  "keywords": ["video", "player"],
  "fallbackLanguage": "zh_CN",
  "main": {
    "url": "index.html",
    "width": 960,
    "height": 640,
    "frame": true,
    "multiple": false
  }
}
```

> 注意：`main.multiple: false` 表示"单例窗口"，重复触发会复用同一窗口并重新发 `onPluginRun`。
> 若要做"按当前选中视频打开播放器"，用 `multiple: false` + 每次 run 时重读选中项即可。

---

## 2. 待验证项与验证方法

### V1 插件页面能否播放 `file://` 视频（决定整个方案可行性）

**问题**：插件窗口用 `eagleplugin://<id>/index.html` 协议加载，且有 `webSecurity: false`，
但 `<video src="file:///D:/.../xxx.mp4">` 是否真能解码播放，未经实测。

**依据**：`app/js/plugin/main.js` 创建窗口时 `webOptions.webSecurity=false`、`nodeIntegration=true`、`contextIsolation=false`；
`app/js/plugin/api.js` 覆盖了 `global.require`（`require('electron')` 返回 `{}`，但 `require('fs')` 正常）。

**验证代码（index.html）**：

```html
<script>
(async () => {
  const log = (...a) => {
    console.log(...a);
    (window.__logs = window.__logs || []).push(a.map(String).join(' '));
    require('fs').appendFileSync(require('path').join(global.__dirname, 'log.txt'),
      '[' + new Date().toISOString() + '] ' + a.map(x => { try { return JSON.stringify(x); } catch (e) { return String(x); } }).join(' ') + '\n');
  };

  // ---- V1：播放 file:// 视频 ----
  const items = await eagle.item.getSelected();     // 先在 Eagle 里选中一个 mp4
  const item = items[0];
  log('V1 selected:', item && item.name, item && item.ext, item && item.fileURL);

  const v = document.createElement('video');
  v.src = item.fileURL;                             // 形如 file:///D:/...
  v.controls = true;
  v.style.width = '100%';
  document.body.appendChild(v);

  v.onloadedmetadata = () => log('V1 metadata OK', v.duration, v.videoWidth + 'x' + v.videoHeight);
  v.onerror   = () => log('V1 ERROR', v.error && v.error.code, v.error && v.error.message);
  try { await v.play(); log('V1 play() resolved'); } catch (e) { log('V1 play() rejected', String(e)); }

  // ---- V2：能否驱动 seek（三种写法都试） ----
  setTimeout(() => {
    v.currentTime = 3;                              // 普通赋值
    log('V2a currentTime=3 ->', v.currentTime);
    // Eagle 内部写法：throttle 后赋值，绕开浏览器 seek 节流
    setTimeout(() => { v.currentTime = 6; }, 50);
    setTimeout(() => { log('V2b currentTime=6 ->', v.currentTime); }, 200);
  }, 1500);

  // ---- V3：倍速 / 音量 / 静音 / 全屏 ----
  setTimeout(async () => {
    v.playbackRate = 1.5; log('V3a playbackRate', v.playbackRate);
    v.playbackRate = 1.0;                              // 基础版要求"可只支持 1.0"
    v.volume = 0.3;    log('V3b volume', v.volume);
    v.muted = true;    log('V3c muted', v.muted); v.muted = false;
    await eagle.window.setFullScreen(true);            // 插件窗口全屏（走主进程）
    log('V3d isFullScreen', await eagle.window.isFullScreen());
    await eagle.window.setFullScreen(false);
    log('V3e fullscreen off', await eagle.window.isFullScreen());
  }, 3000);

  // ---- V4：播放列表（按文件夹） ----
  setTimeout(async () => {
    const folders = item.folders || [];
    log('V4 item.folders', folders);
    if (folders.length) {
      const list = await eagle.item.get({ folders: [folders[0]] });
      log('V4 folder items total', list.length);
      const vids = list.filter(i => /^(mp4|mov|m4v|webm|mkv|avi|wmv|mpg|ts)$/i.test(i.ext));
      log('V4 videos', vids.length, vids.map(i => i.name).slice(0, 10));
      // 观察返回顺序，判断与资源库 UI 顺序是否一致（排序问题见 V5）
      log('V4 first 5 order', vids.slice(0, 5).map(i => i.name + ' @ ' + (i.btime || i.modificationTime)));
    }
  }, 3500);

  // ---- V5：能否拿到"当前视图顺序" ----
  setTimeout(async () => {
    // item.get 默认按 CREATEDATE 排序（见 app/js/plugin/index.js:1536 sortData(items,'CREATEDATE')）
    // 因此"文件夹内 UI 顺序"若要还原，需要自己按元数据再排序
    const folders = item.folders || [];
    if (folders.length) {
      const list = await eagle.item.get({ folders: [folders[0]] });
      const fields = ['name', 'btime', 'mtime', 'modificationTime', 'lastModified', 'size', 'width', 'height', 'duration'];
      log('V5 sample item keys', Object.keys(list[0] || {}));
      log('V5 sample item meta', fields.reduce((o, k) => (o[k] = list[0] && list[0][k], o), {}));
    }
  }, 4000);

  // ---- V6：键盘能否在插件窗口内接管（不被主窗口抢） ----
  window.addEventListener('keydown', (e) => {
    log('V6 key', e.key, e.code, 'ctrl=' + e.ctrlKey, 'target=' + (e.target && e.target.tagName));
    if (e.key === 'ArrowRight') { e.preventDefault(); v.currentTime += 5; log('  -> seek +5s =', v.currentTime); }
    if (e.key === 'ArrowLeft')  { e.preventDefault(); v.currentTime -= 5; log('  -> seek -5s =', v.currentTime); }
    if (e.key === ' ')          { e.preventDefault(); v.paused ? v.play() : v.pause(); log('  -> toggle play, paused=' + v.paused); }
    if (e.key === '[' || e.key === ']') log('  -> prev/next item 切换点');
  });

  log('PoC ready. 请在插件窗口点击一次视频区域使窗口获得焦点，然后按 ←/→/空格 测试。');
})();
</script>
```

---

## 3. 每项验证的判读标准

| 编号 | 验证内容 | 通过标准 | 失败时的后果/替代 |
| --- | --- | --- | --- |
| V1 | `file://` 播放 | `onloadedmetadata` 打出 `duration > 0` 且画面动起来 | 改用 `eagleplugin://` 自定义路径或复制到临时目录；最差需 node 起本地 http 服务 |
| V2 | seek | `currentTime` 赋值后读到接近目标值，画面跳转 | 若被节流，用 Eagle 同样的 `throttle(33ms)` 包装；仍失败则改 `<video>` 隐藏 + 自绘进度条 |
| V3 | 音量/倍速/全屏 | 各自读到预期值，窗口真的全屏 | 全屏失败则用 CSS `position:fixed;inset:0` 伪全屏 |
| V4 | 文件夹列表 | 返回数量与被点文件夹内条目数一致 | 若文件夹过滤不准，改用 `item.getAll()` + 前端过滤（大库慢） |
| V5 | 顺序/元数据 | 拿到 `btime/mtime/duration`，可自定排序 | 若要严格对齐 UI 顺序，需用户手动指定排序规则（如按名称/创建时间） |
| V6 | 键盘 | 插件窗口聚焦时 `keydown` 只到插件，`←/→` 触发 seek 且不切换文件 | 若被主窗口抢，用 `eagle.window.focus()` 先聚焦插件窗口 |

---

## 4. 已知的硬性限制（不必再验证，直接作为设计输入）

1. **无法拦截 Eagle 主窗口的按键**：插件 API 没有 `globalShortcut`、没有主窗口 `webContents` 句柄
   （`app/js/plugin/api.js` 只暴露 `parentID`，`create-plugin-window` 在 `app/js/plugin/main.js` 里另建窗口）。
   → 因此"不改主窗口快捷键"这条约束天然满足，但也意味着**必须有自己的播放窗口**。
2. **无法替换 Eagle 详情页内嵌播放器**：Eagle 用 videojs 播放（`app.bundle.js` 内 `videojs.addLanguage` 文案），
   其控件在 AngularJS 主渲染进程内，插件碰不到。→ "内置窗口改造"这条路走不通。
3. **`require('electron')` 被屏蔽**：`app/js/plugin/api.js` 的 `global.require` 对 `'electron'` 返回 `{}`，
   因此不能自己起 `BrowserWindow`/`globalShortcut`；一切窗口操作只能走 `eagle.window.*`。
4. **`nodeIntegration: true`**：插件页面能直接用 `fs`/`path`/`child_process`（经 `global.require`），
   所以"调外部播放器"（`child_process.spawn('mpv', [...])`）在插件里是可行的。
5. **格式支持取决于 Electron 22 自带解码器**：Eagle 主程序的 `VIDEO_TYPES` 含 `mkv/avi/wmv/ts` 等，
   但那是它自己重构建的视频引擎；插件里的 `<video>` 只有 Chromium 原生解码能力，
   **mkv/avi/wmv 大概率播不了**，mp4(h264)/webm/mov(h264) 可以。→ MVP 限定 mp4/webm/mov。
6. **快捷键习惯不冲突**：插件在自己的窗口里，用 `←/→` 做 seek、`[`/`]` 做切视频、`空格` 播放暂停，
   与主窗口的"方向键切换文件"完全隔离，天然满足"不改变浏览文件时的快捷键习惯"。

---

## 5. 结论判定

- V1–V6 全通过 → 插件路线成立，进入 MVP 开发（见主报告第 5 节分阶段计划）。
- V1 失败 → 退到"外部播放器"路线（`child_process.spawn('mpv', ['--input-ipc-server=...', filePath])`）。
- V1 通过但 V6 失败 → 仍可用，只是要接受"点一下窗口才响应按键"，或在 manifest 里加 `childWindow: true` 让插件窗口成为主窗口子窗口试一次。
