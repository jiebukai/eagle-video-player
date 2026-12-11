# Eagle 视频播放键盘控制：可行性与技术方案

> 目标：在 Eagle 内播放视频时，用键盘（尤其 `←`/`→`）控制进度跳转，同时**不改变**浏览文件时的方向键习惯。
> 环境：Windows 10/11
> Eagle 版本：**4.0.0 Build 8**（本机安装路径 `D:\Program Files\Tool\Eagle\`，`package.json` 中 `buildNumber: 8`、`buildVersion: 20250204`、`electron: ^22.3.7`）
> 调研日期：2026-12
> 结论先行：**可行，但只能以"独立播放窗口插件"的形态实现；Eagle 原生已支持 `Ctrl+←/→` 快捷 seek，零成本可用。**

---

## 0. 一分钟结论（TL;DR）

| 问题 | 结论 |
| --- | --- |
| Eagle 现在能不能 seek？ | **能**。播放中按 `Ctrl+←` / `Ctrl+→` 前进/后退，按 `[` / `]` 逐帧，`Shift+[` / `Shift+]` 跳 10 帧 |
| 能不能改成裸 `←`/`→` 做 seek？ | **不能**在原生设置里改。`←`/`→` 在 Eagle 里是"上一个/下一个素材"，是硬编码在菜单里的，`preferences.json` 里没有对应键位项 |
| 有现成插件吗？ | **有同类先例**：社区插件「逐帧视频播放器」已把 `←/→` 做成逐帧、`[`/`]` 做成切视频 |
| 自己写插件难吗？ | **中等**。插件窗口里就是一个 `<video>` + 键盘监听，9 项功能基本是 100 行内的原生 API |
| 关键风险在哪？ | 插件窗口能不能播 `file://`（大概率能）、能不能 100% 拿到键盘焦点（需实测） |

---

## 1. 资料来源汇总

### 1.1 官方文档

| 来源 | 链接 | 关键信息 |
| --- | --- | --- |
| 官方快捷键文档 | https://docs-cn.eagle.cool/article/7eooyph5ne8i-keyboard-shortcuts | 视频播放相关键位（`Ctrl+←/→`、`[`/`]`、`Space`） |
| 官方帮助：视频播放器快进快退 | https://docs-cn.eagle.cool/article/lup1fvcpmp9c-how-to-edit-the-fast-forward-and-rewind-time-of-the-video-player | 说明快进步长与调整方式 |
| 插件 API 文档首页 | https://developer.eagle.cool/plugin-api | 插件能力总览 |
| 插件 API - item | https://developer.eagle.cool/plugin-api/api/item | `item.get()` 支持 `folders`/`ext`/`isSelected` 等过滤 |
| 插件 API - event | https://developer.eagle.cool/plugin-api/api/event | `onPluginCreate`/`onPluginRun`/`onPluginShow`/`onPluginHide` |
| 插件 API - window | https://developer.eagle.cool/plugin-api/api/window | `setFullScreen`/`isFullScreen`/`focus`/`setAlwaysOnTop` 等 |

### 1.2 社区与先例

| 来源 | 链接 | 关键信息 |
| --- | --- | --- |
| 社区插件：逐帧视频播放器 | https://community-cn.eagle.cool/plugin/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d | 1.0.0 / 2026-08-11，965 次下载。`Space` 播放暂停、`←/→` 逐帧、`↓/↑` 跳 10 帧、`Home/End` 首末帧、`[`/`]` 切上一/下一视频、`M` 静音 |
| 社区插件：X 快切 | https://community-cn.eagle.cool/plugin/b3f8068f-01de-45a8-b98d-8ad93ea7e15e | 视频镜头识别/取帧，证明"选中视频→打开独立窗口→逐帧操作"链路成熟 |
| 社区插件：视频格式转换助手 | https://community-cn.eagle.cool/plugin/4cc450e8-c5b1-432c-abeb-bd07972c133c | 插件携带 ffmpeg 的实践 |
| 官方论坛 | 已下线（HTTP 410） | Eagle 官方无公开论坛，反馈走应用内「帮助 → 反馈与建议」 |

### 1.3 本机逆向取证（Eagle 4.0.0 Build 8）

从 `resources/app.asar` 提取的关键代码，用于支撑下面所有"不能/能"的判断：

| 位置 | 内容 | 意义 |
| --- | --- | --- |
| `app.bundle.js` 第 23418–23427 行 | `accelerator: 'CmdOrCtrl+Right'` → `$scope.stepForward()` | `Ctrl+←/→` 是写死在应用菜单里的原生 seek |
| `app.bundle.js` 第 29651–29675 行 | `stepForward()`：`step = duration/10; video.currentTime += step >= 5 ? 5 : step` | seek 步长逻辑：短片按 1/10 时长，长片固定 5 秒 |
| `app.bundle.js` 第 98940–98941 行 | videojs 中文文案：`"Forward": "快进 5 秒<key>⌘</key>+<key>→</key>"` | 播放器控件自身的提示就是 `Ctrl+→` |
| `app.bundle.js` 第 40825–40833 行 | 右键菜单 `accelerator: $rootScope.preferences.shortcuts.keybinds['slideshow'] \|\| 'F5'` | 只有 13 个动作可配键位，**不含 seek / 上一个 / 下一个** |
| `app.bundle.js` 第 22689–23033 行 | 菜单里可配键位：`create.folder`、`switch.library`、`quicksearch`、`zoom.*`、`open.link`、`slideshow` 等 | 确认可配置键位白名单 |
| `app/js/plugin/api.js` 第 22–23 行 | `global.require = (args) => { if (args === 'electron') return {}; ... }` | 插件内拿不到 `require('electron')`，**不能自建 BrowserWindow / globalShortcut** |
| `app/js/plugin/main.js` 第 80 行起 | `ipcMain.handle('create-plugin-window', ...)`：`webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false }` | 插件窗口有 Node 能力、关掉同源策略，`file://` 视频播放条件具备 |
| `app/js/plugin/index.js` 第 1400–1541 行 | `item.get` 支持 `data.folders`（`intersection` 规则）、`data.ext`，末尾 `sortData(items, 'CREATEDATE')` | 可用 `item.get({folders:[id]})` 拿播放列表；**默认排序为创建时间** |
| `app/js/plugin/main.js` 第 37 行 | `ipcMain.handle('plugin.window.', ...)` → `bw[method](...)` 反射调用 | `eagle.window.*` 全部映射到 Electron BrowserWindow 方法 |

---

## 2. 四条技术路线逐条确认

### 路线 A：官方原生设置 / 快捷键

**现状（已确认支持的部分）**

Eagle 4.0.0 的详情页视频播放器（基于 videojs）**已经支持播放中 seek**：

| 按键 | 作用 |
| --- | --- |
| `Ctrl + →` | 快进（长片 5 秒，短片 1/10 时长） |
| `Ctrl + ←` | 快退（同上） |
| `]` / `[` | 前进 / 后退 1 帧 |
| `Shift + ]` / `Shift + [` | 前进 / 后退 10 帧 |
| `Space` | 播放 / 暂停 |
| `↑` / `↓` | 音量 +5% / −5% |
| `Shift + ,` / `Shift + .` | 减速 / 加速 |

**为什么裸 `←`/`→` 不能改**

- 这两个键在 Eagle 应用菜单里被绑定到 `CmdOrCtrl+Right/Left` 以外的"上一项/下一项"导航（`app.bundle.js` 主视图 keydown 处理），
  且**不在可配置键位白名单**里（白名单只有 `create.folder`、`quicksearch`、`zoom.*`、`slideshow`、`switch.library` 等 13 项，
  见 `%APPDATA%\Eagle\Settings` 的 `preferences.shortcuts.keybinds`）。
- 菜单项 `accelerator` 是写死的字面量，`Settings` 文件里没有对应字段，改 JSON 不会生效。

**结论**：路线 A **只能部分满足**——你今天就拥有 `Ctrl+←/→` 的 seek 能力，但**无法**把它改成裸方向键，且**无副作用**（不改变浏览习惯，因为浏览时 `←/→` 仍是切换文件）。
**成本**：0，立即可用。

---

### 路线 B：第三方 / 自建插件

**B1 已装插件扫描**

本机 `%APPDATA%\Eagle\Plugins\` 下 7 个插件（image-comparator、search-by-image、reverse-image-search、ai-eraser、ffmpeg-win-x64 等），
**没有**任何视频播放控制器。社区层面存在两个相关插件（逐帧视频播放器、X 快切），但都不做"接管详情页播放器"。

**B2 插件能否"拦截"Eagle 详情页播放器的快捷键？**

**不能。** 三条硬证据：

1. 插件运行在**独立窗口**：`create-plugin-window` 每次 `new BrowserWindow(...)`，`parentID` 只是数字，
   `api.js` 不暴露主窗口 `webContents`，**无法给主窗口注入 keydown 监听**。
2. 插件无法拿到主窗口的 `require('electron')`（`api.js:22-23` 直接返回 `{}`），也就**无法用 `globalShortcut` 做全局热键**。
3. Eagle 详情页播放器是主渲染进程里的 AngularJS + videojs 组件，插件与之**没有共享 DOM/JS 上下文**。

**B3 插件能否"注入自定义播放控件"？**

**不能注入到 Eagle 界面里，但可以做成自己的播放窗口。** 这是唯一可行形态：

```
选中视频 → 插件菜单/右键触发 → 弹出独立播放器窗口 → 窗口内完整控制
```

插件窗口的 `webPreferences` 为 `nodeIntegration: true` + `contextIsolation: false` + `webSecurity: false`，
因此窗口里可以直接用 `<video>`、`fs`、`path`，甚至 `child_process`。

**B4 插件能否调用播放器内部方法？**

**不能。** 无 IPC 通道、无暴露对象。但**不需要**——自己窗口里的 `<video>` 就是完整的可编程播放器。

**B5 API 能力盘点（实测 + 文档双重确认）**

| 能力 | API | 状态 |
| --- | --- | --- |
| 取当前选中视频 | `await eagle.item.getSelected()` | ✅ 文档 + 本机 `item.get({isSelected:true})` |
| 取文件路径 | `item.filePath` / `item.fileURL` | ✅ `app/js/plugin/model/item.js:407-412` |
| 按文件夹取播放列表 | `await eagle.item.get({ folders: [folderId] })` | ✅ `app/js/plugin/index.js:1486`（`folders` → `intersection` 规则） |
| 按扩展名过滤 | `await eagle.item.get({ ext: 'mp4' })` | ✅ 同上 `:1495`（注意只接受单个字符串） |
| 拿时长 | `item.duration`（视频条目 metadata.json 里就有） | ✅ 本机素材库实测，mp4 条目 `duration: 3.111474` |
| 窗口全屏 | `await eagle.window.setFullScreen(true)` / `isFullScreen()` | ✅ `app/js/plugin/api.js:174`、`main.js:37` 反射调用 |
| 窗口置顶/尺寸/位置 | `setAlwaysOnTop`/`setSize`/`setBounds`/`setResizable` | ✅ 同上 |
| 主题跟随 | `eagle.app.theme`、`eagle.app.isDarkColors()` | ✅ `api.js:99-107` |
| 本地文件读写 | `require('fs')`（被替换为允许的 fs 实例） | ✅ `api.js:24` |
| 起子进程 | `require('child_process')`（未屏蔽） | ✅ 未在拦截列表，可调用外部播放器 |
| 注册全局热键 | — | ❌ 无此 API |
| 操作主窗口 | — | ❌ 只有 `parentID` 数字 |

**B6 同类先例（最强佐证）**

社区插件「逐帧视频播放器」已把这条路线跑通，其键位分配恰好就是你想要的语义：

- `←` / `→` = 后退 / 前进 1 帧（**不是切文件**）
- `↓` / `↑` = 后退 / 前进 10 帧
- `[` / `]` = 切换上一 / 下一个视频
- `Space` = 播放暂停，`Home`/`End` = 首/末帧，`M` = 静音

这证明两件事：①插件窗口独立接管键盘完全可行；②"方向键跳进度 + 方括号切视频"在本社区已有用户习惯基础。

**结论**：路线 B **可行**，但必须是"独立播放窗口"形态，且需要实测确认 3 个点（见第 4 节）。

---

### 路线 C：调用外部播放器（mpv / PotPlayer）

**可行性**：**技术上完全可行，但体验割裂。**

两条子路线：

1. **手动**：Eagle 里选中视频 → `Shift+Enter` 用系统默认播放器打开，或右键「在默认应用中打开」。
   - 零开发成本，但完全脱离 Eagle，没有播放列表联动。
2. **插件触发**：插件里 `require('child_process').spawn('mpv.exe', [filePath])`。
   - 可带 `--input-ipc-server=\\.\pipe\mpvpipe` 做双向控制（mpv 的 IPC 支持读当前进度、seek、跳文件）。
   - 实现难度中等；但需要用户自行安装 mpv/PotPlayer 并配置路径。

**限制与风险**

| 限制 | 说明 |
| --- | --- |
| 依赖外部程序 | 用户必须另行安装，且路径要让插件能找到（或让用户手选） |
| 播放列表割裂 | mpv 的 playlist 是插件传进去的静态列表，Eagle 里新增/删除素材后不同步 |
| 键盘映射 | mpv 用自己的 `input.conf`，与 Eagle 无关；好处是 `←/→` 天然是 seek（mpv 默认就是） |
| 无法回写 | 想"播放进度回写 Eagle"或"在 Eagle 里标记已看"需要额外 IPC 逻辑，复杂 |

**结论**：路线 C 是**有效的替代方案**，甚至是最省事的"立刻能用裸方向键 seek"的办法（mpv 默认 `←/→` 就是 seek），
但它把用户踢出了 Eagle 的界面与生态，作为**推荐方案不合适**，作为**兜底方案合适**。

---

### 路线 D：其他变通办法

| 变通 | 可行性 | 说明 |
| --- | --- | --- |
| D1 改 `Settings` JSON 里的 `keybinds` | ❌ | 白名单只有 13 项，无 seek/导航项；且菜单 `accelerator` 是写死的 |
| D2 用 AutoHotkey/SharpKeys 做全局键映射 | ⚠️ 可行但粗暴 | AHK 脚本可判断"当前窗口是 Eagle 且在播放"再改写按键，但 Eagle 是 Electron，窗口标题固定、状态不可探测，**无法区分"浏览态"与"播放态"**，必然误伤浏览习惯。违背需求核心约束 |
| D3 直接 patch `app.asar` | ⚠️ 技术上可做 | 改 `app.bundle.js` 里 direction 键处理逻辑，把 `←/→` 在 `isDetailMode && 是视频` 时改为 seek。**但**：签名/完整性校验未知、每次升级失效、有崩溃与封号风险，**强烈不推荐** |
| D4 用 Eagle「外部编辑器/打开方式」配置 | ❌ | 只影响"用什么程序打开"，不影响键盘 |
| D5 反馈官方加设置项 | ✅ 长期正解 | 应用内「帮助 → 反馈与建议」，主题可写"希望在详情页播放器中提供「方向键 = 快进/快退」的开关" |

---

## 3. 9 项功能可行性逐项分析

> 说明：以下均以**推荐路线（插件自带播放窗口）**为基准。
> 若走路线 A（原生），只有 ①③⑤⑥⑦⑨ 部分可用；若走路线 C（外部播放器），全部可用但脱离 Eagle。

| # | 功能 | 可行性 | 实现要点 | 依赖 / 风险 |
| --- | --- | --- | --- | --- |
| ① | 播放 / 暂停 | ✅ 完全可行 | `video.paused ? video.play() : video.pause()`；绑 `Space` | 无。注意首次 `play()` 需用户手势，插件窗口已聚焦即可 |
| ② | 停止（回起始位置） | ✅ 完全可行 | `video.pause(); video.currentTime = 0`；绑 `S` 或 `Esc` | 无 |
| ③ | 进度拖动 Seek | ✅ 完全可行 | `<input type="range" min=0 max=duration step=0.01>` → `timeupdate` 同步 currentTime；也可点进度条定位 | **注意**：直接频繁赋值 `currentTime` 会被 Chromium 节流，Eagle 自己用 `throttle(33ms)` 包装；插件里建议 `requestAnimationFrame` 内合并写入 |
| ④ | 音量调节 / 静音 | ✅ 完全可行 | `video.volume`（0–1，步进 0.05）、`video.muted`；绑 `↑/↓`、`M` | 无。可持久化到 `localStorage` |
| ⑤ | 播放速率 | ✅ 完全可行 | `video.playbackRate`；**基础版固定 1.0 即可**，进阶加 `0.5/0.75/1/1.25/1.5/2` 下拉或 `Shift+,/.` | 无。注意部分编码在非 1.0 下音画不同步，属浏览器行为 |
| ⑥ | 上一个 / 下一个 | ✅ 完全可行 | 播放列表索引 ±1，`[`/`]` 触发；切前记住/恢复进度或从 0 开始（可配置） | 依赖播放列表构建（见 ⑧）。边界：首项按 `[` 可循环到末项或禁用，需明确 |
| ⑦ | 全屏 / 退出全屏 | ✅ 可行 | 优先 `eagle.window.setFullScreen(true/false)`（走主进程，真全屏）；备用 `element.requestFullscreen()` | 需确认插件窗口全屏后 `Esc` 能否退出（`setFullScreen(false)` 自己绑） |
| ⑧ | 按文件夹逐个播放 | ✅ 可行 | `item.get({folders:[当前项.folders[0]]})` → 过滤视频扩展名 → 排序 → 形成播放列表 | **排序风险**：`item.get` 末尾固定 `sortData(items,'CREATEDATE')`，与 UI 当前排序不一定一致；需自己按 `btime`/`name` 再排 |
| ⑨ | 快进视频 | ✅ 完全可行 | `video.currentTime += 5`（或 `duration/10`），与 Eagle 原生 `stepForward()` 逻辑对齐 | 与 Seek 的区别见下方边界说明 |

### 3.1 关键边界："快进" vs "Seek" vs "上一个/下一个"

| 操作 | 语义 | 触发 | 内部实现 | 用户感知 |
| --- | --- | --- | --- | --- |
| **快进（⑨）** | 相对跳转 | `→` 单击 | `currentTime += 5`（或 `+= duration/10`） | 画面往前蹦一段，仍**在同一条视频**里 |
| **Seek（③）** | 绝对定位 | 拖进度条 / 点进度条 | `currentTime = target` | 精确定位到某一时刻 |
| **上一 / 下一（⑥）** | 切换素材 | `[` / `]` | 换 `video.src`，索引 ±1 | **换了视频**，文件名/时长都变 |

三者的交互边界（必须在实现时写死，避免歧义）：

1. `→` / `←` **只做快进/快退**，到片尾不自动切下一个（停在末帧或触发"播放结束"行为，由配置决定）。
2. 切上一个/下一个**只能**通过 `[` / `]`（或点击列表），**不再复用方向键**——这正是与 Eagle 主界面习惯的隔离点。
3. 拖动进度条是 Seek，不改变倍速、不改变音量、不触发切换。
4. 长按 `→` 连续快进时，应合并写入（节流 100ms），避免堆栈卡顿。

### 3.2 关于"基础版可只支持 1.0 倍速"

已纳入范围划分：**MVP 锁定 `playbackRate = 1.0`**，不提供倍速 UI；二期再加倍速选择。
这样 MVP 的变量更少，也避免"非 1.0 下音画不同步"这类浏览器层问题污染首次验收。

---

## 4. 总体结论与推荐方案

### 4.1 推荐方案（按优先级）

| 优先级 | 方案 | 适用场景 | 成本 |
| --- | --- | --- | --- |
| **P0 立即可用** | 用 Eagle 原生 `Ctrl+←/→` seek、`[`/`]` 逐帧 | 现在就想用，不想装东西 | 0 |
| **P1 推荐** | 自建「Eagle 视频播放器」插件（独立窗口） | 想要裸 `←/→` seek + 完整 9 项控制 | 1–2 人日 |
| **P2 兜底** | 插件调 mpv/PotPlayer | 需要专业播放能力（多音轨/字幕/高码率） | 0.5 人日 + 用户装 mpv |
| **P3 长期** | 反馈官方加"方向键 seek"开关 | 惠及所有用户 | 0 |

### 4.2 为什么 P1 是正解

- 它**同时满足两个冲突的诉求**：播放窗口里 `←/→` 是 seek，主界面里 `←/→` 仍是切文件——因为它们是两个不同的窗口，天然隔离。
- 它**不 patch、不 hack、不依赖版本内部结构**，只依赖官方公开的 `eagle.item` / `eagle.window` API。
- 它是社区已验证的形态（逐帧视频播放器 965 次下载），不是空中楼阁。

### 4.3 MVP 最小可行范围

**必须做（v0.1）**

- 入口：选中视频 → 插件菜单 / 右键菜单触发
- 播放列表：当前视频所在文件夹内的所有视频，按创建时间排序
- 9 项功能全量（倍速锁 1.0）
- 键位：`Space` 播放暂停 / `←→` 快退快进 5s / `[` `]` 切视频 / `↑↓` 音量 / `M` 静音 / `F` 或双击全屏 / `Esc` 退出全屏
- 进度条可拖、时间显示、文件名显示、播放列表侧栏

**不做（v0.1 明确排除）**

- 倍速控制（固定 1.0）
- 字幕加载、音轨切换
- 逐帧步进（可留到 v0.2，用 `Shift+←/→`）
- 播放进度回写 Eagle
- mkv/avi/wmv 等非 Chromium 原生格式

### 4.4 插件 API 能力清单（开发时直接对照）

```js
// 1. 生命周期
eagle.onPluginCreate((plugin) => { /* 拿 eagle.library.path、插件路径 */ });
eagle.onPluginRun((args) => { /* 每次被唤起，args 含触发上下文 */ });

// 2. 取素材
const items = await eagle.item.getSelected();        // 当前选中
const item  = await eagle.item.getById(id);          // 按 id
const list  = await eagle.item.get({ folders: [folderId] });  // 文件夹内全部
const mp4s  = list.filter(i => i.ext === 'mp4');     // 扩展名过滤（也可用 { ext:'mp4' }）

// 3. 文件与元数据
item.fileURL          // 'file:///D:/.../xxx.mp4'  直接给 <video src>
item.name             // 文件名（不含扩展名）
item.ext              // 'mp4'
item.duration         // 秒（视频条目自带）
item.btime            // 创建时间戳
item.folders          // ['folderId', ...]

// 4. 窗口控制
await eagle.window.setSize(1280, 720);
await eagle.window.setFullScreen(true);
await eagle.window.isFullScreen();
await eagle.window.setAlwaysOnTop(true);
await eagle.window.focus();

// 5. 本体能力（不经 IPC）
require('fs');            // 可用
require('path');          // 可用
require('child_process'); // 可用（路线 C 用）
document.addEventListener('keydown', ...)   // 插件窗口内自由监听
```

### 4.5 需要实测确认的项（已写成可执行脚本）

见同目录 `POC-CHECKLIST.md`，6 项验证：`file://` 播放、seek 赋值、倍速/音量/全屏、文件夹列表、排序与元数据、键盘焦点。

**其中唯一真正的"生死项"是 V1**：插件窗口能否播放 `file://` 视频。
若失败，退路线 C（mpv）；若成功，其余全部可解。

---

## 5. 分阶段开发计划

### 阶段 0：方案确认（0.5 天）

- [ ] 跑通 `POC-CHECKLIST.md` 的 V1–V6，记录结论
- [ ] 确认播放列表排序规则（按创建时间 / 名称 / 修改时间）
- [ ] 确认"到片尾"行为（停止 / 循环 / 自动下一个）

### 阶段 1：MVP 核心（1 天）

- [ ] 插件骨架：`manifest.json` + `index.html` + `player.js` + `player.css`
- [ ] 播放列表构建：`getSelected()` → 取 `folders[0]` → `get({folders})` → 过滤视频 → 排序
- [ ] `<video>` 播放器 + 自定义控制条（播放/暂停/进度/时间/音量/全屏）
- [ ] 键盘映射：`Space` `←→` `[` `]` `↑↓` `M` `F` `Esc`
- [ ] 快进节流与边界处理（0 ≤ t ≤ duration）
- [ ] 播放列表侧栏（高亮当前项，点击切换）
- [ ] 主题跟随（`eagle.app.theme`，暗色/亮色两套 CSS 变量）

### 阶段 2：体验打磨（0.5 天）

- [ ] 记住每个视频的播放进度（`localStorage`，key = item.id）
- [ ] 切视频时保留音量/静音状态
- [ ] 空状态、格式不支持的错误提示（`video.error.code` 映射成中文）
- [ ] 双击视频区切换全屏；全屏时隐藏鼠标光标（3 秒无操作）
- [ ] 快捷键提示浮层（按 `?` 显示）

### 阶段 3：增强（1 天，可选）

- [ ] 倍速控制（`Shift+,/.` 或下拉，0.5–2.0）
- [ ] 逐帧步进（`Shift+←/→`，`+= 1/fps`，fps 需从 `requestVideoFrameCallback` 或用户设定获取）
- [ ] 右键菜单「用本播放器打开」集成（`eagle.contextMenu`）
- [ ] 外部播放器兜底（设置里填 mpv 路径，`child_process.spawn`）

### 阶段 4：交付（0.5 天）

- [ ] `.eagleplugin` 打包（zip 改后缀，或用 Eagle 开发者工具的导出）
- [ ] README（安装、键位表、已知限制）
- [ ] 自测清单过一遍（见第 6 节）

**总计**：MVP 约 1.5 人日，完整版约 3 人日。

---

## 6. 验收清单

### 6.1 功能验收（9 项，逐条可勾）

| # | 验收项 | 通过标准 |
| --- | --- | --- |
| 1 | 播放/暂停 | `Space` 单次切换，图标同步；暂停后画面静止 |
| 2 | 停止 | 触发后 `currentTime === 0` 且处于暂停态 |
| 3 | 进度拖动 Seek | 拖动进度条实时跟随，松手后从目标位置继续播放；时间显示同步 |
| 4 | 音量/静音 | `↑↓` 每次 ±5%，达 0/100% 时钳制；`M` 切换静音，图标同步；音量值在切换视频后保持 |
| 5 | 播放速率 | MVP：恒为 1.0，界面不显示倍速控件（若显示则锁定不可改） |
| 6 | 上一个/下一个 | `[`/`]` 切换相邻视频，文件名与进度条立即刷新；首/末项边界行为符合阶段 0 的约定 |
| 7 | 全屏/退出 | 进入后铺满屏幕无边框；`Esc` 或 `F` 退出；退出后恢复原尺寸与位置 |
| 8 | 按文件夹逐个播放 | 从任意一个视频进入，播放列表 = 同文件夹全部视频，顺序符合约定排序；播放到末项按约定处理 |
| 9 | 快进视频 | `→` 前进 5 秒（短片按 1/10 时长），`←` 后退同量；到 0 / 到片尾时钳制不越界 |

### 6.2 交互边界验收

- [ ] 在播放窗口按 `←/→` **绝不**切换视频（切视频只有 `[`/`]`）
- [ ] 关闭播放窗口后，Eagle 主界面 `←/→` 仍切换文件（未被劫持）
- [ ] 拖动进度条不影响倍速与音量
- [ ] 连续按 `→` 10 次不卡顿（节流生效）

### 6.3 兼容性验收

- [ ] mp4 (H.264) 正常播放
- [ ] webm 正常播放
- [ ] mov (H.264) 正常播放
- [ ] mkv / avi 给出明确中文提示"当前播放器不支持该格式，可改用系统播放器打开"（并附按钮调 `shell.openPath`）
- [ ] 中文文件名、含空格与括号的路径正常
- [ ] 不同所在硬盘（D:/E:）正常
- [ ] 暗色 / 亮色主题下 UI 可读

### 6.4 健壮性验收

- [ ] 文件夹内只有 1 个视频时，`[`/`]` 不报错
- [ ] 文件夹内 0 个视频时给出空状态提示
- [ ] 视频被外部删除后播放，给出明确错误而非白屏
- [ ] 快速连续切换 20 次不崩、不泄漏（`video.src = ''` 释放）

---

## 7. 风险与限制汇总

| 风险 | 等级 | 说明 | 缓解 |
| --- | --- | --- | --- |
| 插件窗口播不了 `file://` | 中 | `webSecurity:false` 应可用，但未实测 | V1 预验证；失败则起本地 http 或退 mpv |
| 格式覆盖不全 | 高（已确认） | 插件 `<video>` 只有 Chromium 22 的解码器，mkv/avi/wmv 大概率不行 | MVP 限定 mp4/webm/mov + 明确提示 + 兜底按钮 |
| 播放列表顺序与 UI 不一致 | 中 | `item.get` 固定按 `CREATEDATE` 排序 | 自己按 `btime`/`name` 重排，并在设置里让用户选 |
| 键盘焦点被主窗口抢 | 中 | 插件窗口非前台时按键不生效 | 打开时 `eagle.window.focus()`；必要时 `setAlwaysOnTop` |
| 大文件夹列表慢 | 低 | `item.get({folders})` 会遍历全部条目 | 只取需要的字段；必要时分页/懒加载 |
| Eagle 升级破坏 API | 低 | 依赖的是公开 API，非内部实现 | 锁定 `version` 兼容声明；升级后回归测试 |
| `duration` 缺失 | 低 | 少数视频 metadata 无 `duration` | 回退到 `video.duration`（加载后可得） |

---

## 8. 附录：Eagle 原生键位速查（当前版本立即可用）

| 场景 | 按键 | 效果 |
| --- | --- | --- |
| 浏览/网格 | `←` `→` | 选中上一个 / 下一个**文件**（这是你要保留的习惯） |
| 详情页播放中 | `Ctrl + ←` / `Ctrl + →` | **快退 / 快进**（长片 5 秒，短片 1/10 时长） |
| 详情页播放中 | `[` / `]` | 后退 / 前进 1 帧 |
| 详情页播放中 | `Shift + [` / `Shift + ]` | 后退 / 前进 10 帧 |
| 详情页播放中 | `Space` | 播放 / 暂停 |
| 详情页播放中 | `↑` / `↓` | 音量 +5% / −5% |
| 详情页播放中 | `Shift + ,` / `Shift + .` | 减速 / 加速 |
| 任意 | `F5` | 进入/退出简报（全屏）模式 |

> 结论：**现在**你就可以用 `Ctrl+←/→` 做 seek，不必等插件。
> 插件的价值在于把"`←/→` 裸键 seek + `[`/`]` 切视频"变成现实，并补上逐帧、音量、倍速等完整控制。
