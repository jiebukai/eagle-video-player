# 交付说明 · Eagle 视频播放器插件 v0.2.0

## 这包里有什么

| 路径 | 作用 | Eagle 是否加载 |
| --- | --- | --- |
| `manifest.json` | 插件清单（窗口尺寸、语言表） | ✅ 必需 |
| `index.html` | 播放器外壳（内联 SVG 图标） | ✅ 必需 |
| `logo.png` | 插件图标 | ✅ 必需 |
| `_locales/zh_CN.json` | 插件名与界面文案（简体） | ✅ **必需，且目录名必须是 `_locales`** |
| `_locales/zh_TW.json` | 繁体 | ✅ 必需 |
| `_locales/en.json` | 英文（fallbackLanguage） | ✅ 必需 |
| `src/player.js` | 播放控制、键位映射（`KEYMAP` + `ACTIONS`）、UI 与列表同步 | ✅ 必需 |
| `src/player.css` | 全白主题样式 | ✅ 必需 |
| `src/playlist.js` | 调 Eagle 本地 API 取素材、探测元数据、排播放列表 | ✅ 必需 |
| `src/demo-data.js` | 离线演示（`index.html?demo=1` 用 canvas 现录占位视频） | ⬜ 可选 |
| `src/smoke-test.js` | 键盘冒烟测试 | ⬜ 可选 |
| `README.md` | 安装说明、键位表、已知限制、打不开怎么排查 | — |
| `REPORT.md` | 技术路线调研与可行性分析（含来源链接） | — |
| `POC-CHECKLIST.md` | PoC 验证脚本 | — |
| `tools/selfcheck.js` | 静态自检 | — |
| `tools/make-logo.py` | 生成图标 | — |

> 漏掉 `_locales` 目录（或写成 `locales`）会导致启动时弹
> `Initialization error, could not find the specified i18n file …\_locales\zh_CN.json.`
> —— 这是 Eagle 的路径校验，不是插件 bug。

## 三步装上

1. 解压整个文件夹到 `%APPDATA%\Eagle\Plugins\eagle-video-player\`
   （macOS：`~/Library/Application Support/Eagle/Plugins/eagle-video-player/`）
2. 打开 Eagle → 插件 → 找到「视频播放器」→ 点开，首次弹窗**允许文件访问**
3. 视频开始播放后：`←` / `→` 快退 / 快进 5 秒，`[` / `]` 换视频，`Tab` 开合播放列表，`?` 看全部键位

升级时**整目录覆盖**即可（Eagle 不必重启，但要关掉已打开的插件窗口再重开）。

## v0.2.0 相对 v0.1.0

| 反馈 | 处理 |
| --- | --- |
| 插件名显示 `%name%` | `manifest.json` 改为官方写法 `"name": "{{manifest.app.name}}"` + `"languages": ["zh_CN","zh_TW","en"]`，名称写在 `_locales/*.json` |
| 启动报 i18n 文件找不到 | 补齐 `_locales/` 三语文件（此前目录名与内容都不对） |
| 全屏按键不生效 | `isFullScreen()` 返回 Promise，原写法 `!isFullScreen()` 恒为 false；改为 `await` 后取反，并加 `maximize/unmaximize` 与 DOM `requestFullscreen` 两级兜底 |
| 没有播放列表 | 右侧新增 PotPlayer 式列表面板（序号 / 文件名 / 时长·分辨率 / 当前项高亮 / 点击切换 / 自动滚动 / `Tab` 折叠） |
| 按键风格不统一 | 全部换成内联 SVG 线性图标，全白底 + 浅灰边线 + 蓝色强调 |

另外：`<video>` 解码失败不再静默 —— 控制台打印 `MEDIA_ERR_*` 与文件路径，界面上给出可读提示，列表项标记「无法解码」，按 `]` 直接跳过。

## 验证结果

**静态自检** `node tools/selfcheck.js` —— 8 项全过、0 提示：

- `manifest.json` 可解析且必填字段齐全；`languages` 为字符串数组；`_locales` 覆盖全部声明语言且含 `manifest.app.name`
- `index.html` 引用的本地资源全部存在；50 个 DOM id 定义齐全
- `player.js` / `playlist.js` 语法通过
- `KEYMAP` 26 个绑定都对应到已实现的 `ACTIONS`
- 帮助面板键位与 `KEYMAP` 一致

**Chrome 实跑（file:// + `?demo=1`，3 段真实 webm）**：

- `→` 到片尾时钳位到 duration；`←` ×2 回退 10 秒；`Shift+→` +1 秒；`Ctrl+→` +60 秒被钳
- `]` / `[` 在 3 条列表间前后切换；`Tab` 折叠/展开列表；`?` 开合帮助；数字 `5` 跳到 51.1%
- `Alt+→` 的 `defaultPrevented === false`（正确放行）
- 全屏用 mock 的 `eagle.window` 验证调用序列：`f` → `isFullScreen() -> false` → `setFullScreen(true)`；再按 → `isFullScreen() -> true` → `setFullScreen(false)`；全屏中 `Esc` → `setFullScreen(false)`；点按钮 → `setFullScreen(true)`

**键盘冒烟测试** `await POCTest.runKeyboardSmokeTest()`：11 / 11 通过（假 video 驱动，与真实解码无关）。

## 已知限制

- **格式**：只支持 Chromium 能解码的 `mp4 / mov / m4v / webm`。`mkv / avi / wmv / flv` 跳过并提示。
- **HEVC(H.265) / 10bit / ProRes 通常解不出来**，不少 **4K 素材**属于这一类 —— 这些请继续用 Eagle 自带预览或外部播放器（例如 PotPlayer）。这是浏览器解码器的边界，不是插件能绕过的。
- 插件是独立窗口，默认从列表第一个视频播；不跟随 Eagle 里当前选中的那一个（官方 API 拿不到实时选中状态）。
- 依赖 Eagle 主程序在运行（`127.0.0.1:41595`），未启动时界面会给提示和「重试」。

## 真机联调提示

若首次在 Eagle 内运行遇到问题，按顺序看：

1. 弹 `Initialization error … i18n file` → `_locales` 缺失/命名错误，见上。
2. 列表为空 → 当前打开的库没有上述扩展名文件，或插件读的是另一个库。
3. 某个视频弹「无法解码」→ 见「已知限制」第 2 条，按 `]` 跳过。
4. 其它异常 → 打开插件窗口的开发者工具（清单里 `devTools: false` 可临时改 `true`），看控制台里带 `MEDIA_ERR` 的那条日志。
