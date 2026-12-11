# 视频播放器（Eagle 插件）

一个**独立窗口**的视频播放器，用原生 `<video>` 自己实现键盘控制，从而做到：

- **方向键 `←` / `→` 只管进度**（±5 秒），永远不会切到上一个/下一个视频；
- 切换视频改用 `[` / `]`（或 `,` / `.`）—— **和 Eagle 浏览文件时用左右键翻素材的习惯互不冲突**，因为这是另一个窗口；
- 右侧有 PotPlayer 那种**播放列表**，点条目即切；
- 界面走简约全白 + 线性图标风格。

> 面向版本：**Eagle 4.0（build 20250204）及以上**，Windows / macOS。

---

## 0.2.0 改了什么（针对上一轮 5 条反馈）

| # | 现象 | 根因 | 修法 |
| --- | --- | --- | --- |
| 1 | 插件列表里名字显示成 `%name%` | `manifest.json` 用了非官方占位符 `%name%`，`languages` 写成了 `[{key,name}]` 对象数组 | 改成官方写法：`"name": "{{manifest.app.name}}"`，`"languages": ["zh_CN","zh_TW","en"]`，名称从 `_locales/zh_CN.json` 的 `manifest.app.name` 读取 |
| 2 | 一打开就弹 `Initialization error, could not find the specified i18n file ... \_locales\zh_CN.json` | 目录名写成了 `locales/`（官方要求**下划线前缀** `_locales/`），文件根本没有 | 新建 `_locales/{zh_CN,zh_TW,en}.json`，并让自检在缺文件时直接报错 |
| 3 | 全屏按键没反应 | `setFullScreen(!isFullScreen())` —— **`isFullScreen()` 返回 Promise**，`!Promise` 恒为 `false`，所以永远只执行 `setFullScreen(false)` | 改成 `await isFullScreen()` 后再取反；并加三级兜底：`setFullScreen` → `maximize/unmaximize` → DOM `requestFullscreen` |
| 4 | 没有播放列表 | 只管单文件播放 | 右侧新增播放列表面板：序号 + 文件名 + 时长/分辨率，当前项高亮，点击切换，自动滚动；`Tab` 折叠 |
| 5 | 按钮是彩色 emoji，风格不统一 | 用的 `⏮ ⏯ ⏭ 🔊` 等字形 | 全部换成**内联 SVG 线性图标**，白底、浅灰边线、蓝色强调，hover/激活态统一 |

另外补了两个与"打不开"直接相关的改动：

- **解码失败不再静默**：`<video>` 报错时把 `MEDIA_ERR_*` 码、文件路径打到控制台，并弹出可读提示、在列表里把该条目标灰（标题后挂「无法解码」小标签），按 `]` 直接跳过。
- **错误提示更具体**：Eagle 没启动时提示"请确认 Eagle 主程序在运行"，并给「重试」按钮，而不是白屏。

---

## 为什么不是改 Eagle 自带播放器

调研结论（详见 [REPORT.md](REPORT.md)）：

| 路线 | 结论 |
| --- | --- |
| 官方原生 | 自带播放器把 `←` / `→` 硬绑「上一个/下一个」。新版只给了 `Ctrl+←/→`、`,`/`.`、`[`/`]` 等替代键，设置里**没有**能把左右键改回 seek 的开关 |
| 第三方插件拦播放器按键 | ❌ 插件跑在独立 webview，拿不到 Eagle 主窗口的键盘事件，也访问不到内置播放器实例 |
| 外部播放器（mpv / PotPlayer） | 可行（Eagle 里 `Shift+Enter` 用默认程序打开），但每看一个视频都要跳出 Eagle |
| **独立播放器窗口（本插件）** | ✅ 既能用左右键 seek，又完全不动 Eagle 的原有快捷键 |

---

## 安装

### 从文件夹加载（推荐，便于改）

1. 把整个目录放到：
   - Windows：`%APPDATA%\Eagle\Plugins\eagle-video-player\`
   - macOS：`~/Library/Application Support/Eagle/Plugins/eagle-video-player/`
   必须包含：`manifest.json`、`index.html`、`logo.png`、`src/`、`_locales/`。**`_locales` 不能漏，也不能写成 `locales`。**
2. 打开 Eagle → **插件 → 开发者选项 → 开发插件 → 新增插件**，选中 `manifest.json`；
   或直接在「插件」面板里找到「视频播放器」点开。
3. 首次打开如提示文件访问授权，请**允许**。插件通过 Eagle 本地 API（`127.0.0.1:41595`）读素材库。

> 改完代码要在 Eagle 里**重新运行一次插件**（关掉窗口再点开）才会加载新文件；Eagle 自身不必重启。

> `REPORT.md`、`POC-CHECKLIST.md`、`tools/`、`src/demo-data.js`、`src/smoke-test.js` 只是调研与自检材料，Eagle 不会加载，可以删。

---

## 界面

![界面截图](docs-preview-player.png)

> 上图是 `index.html?demo=1` 生成的演示数据（3 段 webm），不是 Eagle 内实拍。
> 结构与实测一致：左侧画面、右上关闭、右侧播放列表、底部进度 + 时间码 + 计数 + 控制条。

```
┌─────────────────────────────────────────────┬──────────────┐
│  文件名.mp4                    〔关闭〕      │  播放列表  3  │
│  1920×1080 · 04:31                          │ ───────────  │
│                                             │ 1  示例 A    │
│                                             │ 2  示例 B  ◀ │
│              （画面）                        │ 3  示例 C    │
│                                             │              │
├─────────────────────────────────────────────┤              │
│ ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬         │              │
│ 00:42 / 04:31                        3 / 3  │              │
│ ⏮  ▶  ⏭ │ 🔊 ▭▭▭▭ │ − 1× + │ ↻ │ ? │ ⛶    ☰ │              │
└─────────────────────────────────────────────┴──────────────┘
```

- 播放中鼠标静止 2.5 秒，顶部与底部条自动淡出，动一下鼠标就回来；
- 单击画面 = 播放/暂停，双击画面 = 全屏。

---

## 键位表

打开插件后按 `?` 或 `/` 随时调出这张表。

### 进度（重点）

| 按键 | 动作 |
| --- | --- |
| `←` / `→` | 后退 / 前进 **5 秒**（连按累加，不会跳视频） |
| `Shift` + `←` / `→` | 后退 / 前进 1 秒（微调） |
| `Ctrl` + `←` / `→` | 后退 / 前进 60 秒 |
| `Home` / `End` | 跳到开头 / 结尾 |
| `0` – `9` | 跳到 0% – 90% |

### 播放与切换

| 按键 | 动作 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `[` / `]`（或 `,` / `.`） | **上一个 / 下一个视频** |
| `Tab` | 显示 / 隐藏播放列表 |
| `S` | 停止（回到 0 秒） |
| `=` / `-` | 加速 / 减速（0.25×–3×） |
| `↑` / `↓` | 音量 +5% / −5% |
| `M` | 静音开关 |
| `L` | 循环当前视频 |
| `F`（或双击画面） | 全屏 / 退出全屏 |
| `Esc` | 退出全屏 → 关闭帮助（按优先级） |
| `?` 或 `/` | 显示 / 隐藏快捷键帮助 |

`Alt` 组合键一律放行不拦截（留给系统与窗口管理）；焦点在输入框时不拦截任何键。

---

## 它做什么、不做什么

**做**：用 Eagle 本地 API 拉取素材库里的视频排成播放列表；用 Chromium 内置解码器播放；键位语义完全由插件定义。

**不做 / 已知限制**：

1. **格式受限**：只支持 Chromium 能解的 `mp4 / mov / m4v / webm`。`mkv / avi / wmv / flv` 会跳过并计数提示。
   **HEVC(H.265)**、10bit、ProRes、部分 DV 素材通常解不出来 —— 包括不少 **4K 素材**（很多 4K 视频是 HEVC 编码）。这类仍请用 Eagle 自带预览窗口或外部播放器。
2. **不是"接着 Eagle 里正在播的那个"**：插件是独立窗口，默认从列表第一个视频开始。想从某个视频开始，可先用 `?folderId=` 调用（见下）。
3. **依赖 Eagle 在运行**（`127.0.0.1:41595`），没开时界面会给提示和「重试」。
4. 排序遵循 Eagle API 返回顺序，暂不支持自定义排序。

### 视频打不开怎么排查

插件已经会把原因写出来，按顺序看：

1. **弹「无法播放 … (MEDIA_ERR_DECODE / MEDIA_ERR_SRC_NOT_SUPPORTED)」** → 编码不被 Chromium 支持（极大概率是 HEVC/4K）。用 Eagle 自带预览或外部播放器；列表里该条目会挂「无法解码」，按 `]` 跳过。
2. **文件在 PotPlayer 里也打不开** → 文件本身坏了或下载不完整，与插件无关。
3. **Eagle 原生预览能播、插件播不了** → 属于第 1 类（Eagle 用系统/FFmpeg 解码，比 Chromium 宽）。
4. **整页报 `Initialization error, could not find the specified i18n file`** → `_locales` 目录缺失或命名错误，按上面「0.2.0 改了什么」第 2 条修。
5. **列表是空的** → 当前库没有扩展名在 `mp4/mov/m4v/webm` 里的素材；或库里文件全在别的库（插件读的是 Eagle **当前打开**的库）。

---

## 开发与自检

```bash
# 静态自检：manifest 字段、_locales 是否齐全、资源是否存在、DOM id 是否齐全、
# KEYMAP 每个绑定是否都有实现、帮助面板键位是否与 KEYMAP 一致
node tools/selfcheck.js

# 浏览器里直接打开 index.html 时的离线演示（生成 3 段占位视频，约 1~2 分钟）
#   index.html?demo=1
# 键盘冒烟测试（假 video 驱动，不依赖真实文件）
#   控制台执行：await POCTest.runKeyboardSmokeTest()
```

`src/playlist.js` 用 `require('fs')` 探测本地视频元数据；在浏览器里没有 Node 时退回演示模式，属预期行为。

已验证（Chrome 实跑）：`→` `←` 精确 ±5 秒且两端钳位、`Shift`/`Ctrl` 步长、`]`/`[` 切歌、`Tab` 折叠列表、`?` 开合帮助、数字键跳转、`Alt+→` 不被拦截、全屏 `F` 两态切换与全屏中 `Esc` 退出（用 mock 的 `eagle.window` 验证调用序列为 `isFullScreen() → setFullScreen(true/false)`）。

### 工程结构

```
manifest.json            Eagle 插件清单
index.html               播放器外壳（含内联 SVG 图标）
logo.png                 插件图标
_locales/zh_CN.json      插件名与界面文案（简体）
_locales/zh_TW.json      繁体
_locales/en.json         英文
src/player.js            播放控制、键位映射（KEYMAP + ACTIONS）、UI 与列表同步
src/player.css           全白主题样式
src/playlist.js          调 Eagle API 取素材、探测元数据、排播放列表
src/demo-data.js         离线演示数据（canvas 录占位视频）
src/smoke-test.js        键位冒烟测试
tools/selfcheck.js       静态自检
tools/release.js         一键发版（版本号→自检→打包→SHA→tag/Release→上传→回下载校验）
tools/make-logo.py       生成图标
REPORT.md                调研报告（路线对比与来源）
docs-preview-player.png  界面截图（?demo=1 演示数据，非 Eagle 内实拍）
```

---

## 发版（维护者）

`tools/release.js` 用一条命令跑完全部发版流程。零依赖，只用 Node 内置模块（Node 18+ 即可，本机 v24 实测）。

```bash
node tools/release.js --check          # 只读检查：token 身份、仓库权限、目标版本号是否已被占用
node tools/release.js --dry-run 0.2.2  # 完整演练：自检 + 打包 + 算 SHA，不动 git、不碰 GitHub
node tools/release.js 0.2.2            # 正式发版
node tools/release.js --draft 0.2.2    # 发成草稿，先自己看一眼再点 Publish
```

它依次做十件事：

1. 校验版本号（必须大于 `manifest.json` 里的当前值，且没被已有 tag / Release 占用）
2. 把 `manifest.json` 的 `version` 写成新版本号（保留原有缩进格式）
3. 跑 `tools/selfcheck.js`，不通过就停
4. 打包 zip（脚本内手写 ZIP 写入，不依赖 7-Zip / `Compress-Archive`；`tools/release.js` 自身不会被打进包里）
5. 计算 SHA-256
6. `git commit` + `git tag -a v<版本>`
7. `git push` 分支与 tag
8. 建 Release（同 tag 已存在则复用），正文里的变更列表由 `git log` 自动生成
9. 上传资产（同名旧资产先删后传）
10. **回下载校验**：把刚传上去的文件再从 GitHub 拉回来，比对大小和 SHA-256

> zip 内所有条目共用同一个时间戳（上一个提交的时间），所以**内容相同 ⇒ zip 字节完全相同**：`--dry-run` 打印的 SHA-256 就是最终产物的 SHA-256，可以提前核对。
>
> 任何一步失败，脚本会把 `manifest.json` 的版本号还原，修好后用**同一个版本号**重跑即可续接 —— commit、tag、Release、资产上传四步都做了幂等处理。

凭据按顺序取：`GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_PERSONAL_ACCESS_TOKEN` 环境变量 → Windows 凭据管理器（git 的 `wincred`）→ `~/.git-credentials`。脚本只报告来源和长度，**不打印 token 内容**，也不落盘。

常用参数：`--allow-dirty`（连同未提交的改动一起发）、`--no-push`（只做本地部分，不碰 GitHub）、`--skip-verify`（跳过回下载校验）、`--note "…"` 或 `--note-file <文件>`（在自动生成的变更列表后面追加发版说明）、`--color` / `--no-color`（是否使用 ANSI 颜色，默认跟随输出是否为终端）。

### 搬到别的项目用

这个脚本不绑定 Eagle 插件。把 `tools/release.js` 复制到任意仓库的 `tools/` 下，再在仓库根写一个可选的 `release.config.json`：

```json
{
  "packageName": "some-cli-tool",
  "displayName": "Some CLI Tool",
  "rootFiles": ["package.json", "README.md", "index.js", "LICENSE"],
  "packDirs": ["lib", "locales"],
  "selfcheck": "",
  "versionFile": "package.json",
  "versionField": "version"
}
```

所有字段都可省略，缺省值就是本项目（Eagle 插件）的设置。常用字段：

| 字段 | 缺省 | 说明 |
| --- | --- | --- |
| `packageName` | `eagle-video-player` | zip 顶层目录名，也是资产文件名前缀 |
| `displayName` | `Eagle 视频播放器插件` | Release 标题里的项目名 |
| `rootFiles` | 9 个插件的根文件 | 打进包里的根级文件，`*` 与 `!` 支持排除 |
| `packDirs` | `src`、`_locales`、`tools` | 整体打包的子目录 |
| `selfcheck` | `tools/selfcheck.js` | 发版前跑的自检脚本，设为 `""` 跳过 |
| `versionFile` / `versionField` | `manifest.json` / `version` | 版本号写在哪个文件、哪个字段（正则就地改写，不重排 JSON） |
| `releaseBody` | 插件安装说明 + 键位表 | Release 正文模板数组，支持 `{{name}} {{ver}} {{zipName}} {{size}} {{sha}} {{changes}} {{repoUrl}}` |

写错字段名会直接报错并列出全部可用字段，不会静默忽略。脚本其余部分（打包、SHA、幂等、回下载校验）与项目无关，拿来即用。

> 唯一的环境依赖是 git 远程和 GitHub 凭据；`--check` 会先告诉你 token 身份和仓库权限对不对。

---

## 想改键位

键位集中在两张表里，改完跑 `node tools/selfcheck.js`（它会同步检查帮助面板）：

- `src/player.js` 的 `KEYMAP`（按键串 → 动作名）与 `ACTIONS`（动作名 → 函数）；
- 步长在 `state.SEEK_STEP / SEEK_STEP_SMALL / SEEK_STEP_LARGE`（5 / 1 / 60 秒）。

例如主步长改 10 秒：`SEEK_STEP: 10`。
例如想用 `P` 切上一个：`KEYMAP` 里加 `'p': 'prev'`，再在 `index.html` 的帮助面板补一行 —— 自检会告诉你有没有漏。
