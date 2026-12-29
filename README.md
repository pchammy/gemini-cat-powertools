<div align="center">
  <img src="./media/gemini-cat-avatar.png" width="128" height="128" alt="Gemini Cat PowerTools Avatar" />
  <h1>Gemini Cat PowerTools</h1>
  <p><strong>Antigravity 对话页原生浮层伴侣（Shadow DOM）与 Windows PyQt6 / QtOpenGL 桌面悬浮宠</strong></p>
  <p>
    <a href="https://github.com/pchammy/gemini-cat-powertools/actions/workflows/ci.yml"><img src="https://github.com/pchammy/gemini-cat-powertools/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/license-MIT-6366f1.svg" alt="License: MIT" />
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933.svg" alt="Node.js >= 20" />
    <img src="https://img.shields.io/badge/python-%3E%3D3.10-3776AB.svg" alt="Python >= 3.10" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Antigravity-0078D4.svg" alt="Platform" />
  </p>
  <p>
    <strong>简体中文</strong> · <a href="./README.en.md">English</a> · <a href="./CHANGELOG.md">更新日志</a> · <a href="./CONTRIBUTING.md">参与贡献</a> · <a href="./SECURITY.md">安全策略</a> · <a href="./THIRD_PARTY_NOTICES.md">第三方声明</a>
  </p>
</div>

<p align="center">
  <img src="./docs/preview.png" alt="Gemini Cat PowerTools 离屏渲染预览（亮暗主题、键位气泡、待机微动作、挤扁探头、配额环与状态徽章）" width="100%" />
</p>

## 项目简介

**Gemini Cat PowerTools（Gemini 娘伴侣）** 为 Antigravity 与 Windows 桌面提供轻量、高帧率且注重隐私的桌面伴侣体验，采用统一成年 `grown-adult` 形态与浅色珠光星穹默认风格。

- **Antigravity 对话页原生浮层（Shadow DOM）**
  - `grown-adult` 混合 ArtMesh WebGL2 / Canvas2D 绑定（默认 `starry-dress` 与 `starry-jk` 均为完整 `2048x1776` WebP 图集，含完整表情、8 个坐姿动作与 8 个漫游帧），内置 16 种待机微动作、鼠标跟随、输入框漫游、离座散步与窄窗口自动挤边避让；小尺寸（`scale < 0.9`）自动简化桌椅与键盘道具。
  - **形象衣橱 & 专注陪伴**：内置形象衣橱（`media/outfitManifest.json`、`desktop/pet_wardrobe.py`）、离座漫游（`desktop/pet_roam_window.py`）、**一键专注模式 / 勿扰**（`Ctrl+Alt+Shift+D`，屏蔽自主微动作、漫游、非强制气泡并降低空闲帧率）与 **5 档零衰减陪伴等级**（`COMPANION_RANKS`）。
  - 实时 **Agent 状态徽章**（`idle` / `thinking` / `running_tool` / `waiting_approval` / `error` / `done`），支持点击跳转对应 `/c/<conversationId>` 会话。
  - **双弧配额环**（5h 内圈 + weekly 外圈，低额度提醒阈值 `20%` / `5%`）并结合任务完成 USD 花销气泡。
  - `sidecar/nativeOverlayHost.mjs` 对注入脚本的 Base64 图集载荷做了去重，并通过 `media/sharedRules.json` 的 `hubPathPattern` 仅作用域为主站对话与管理页。
  - 精简 v2 右键菜单（`media/menuSpec.json`）与中英文双语文案（`media/i18n.json`）。
- **Windows 桌面悬浮宠（PyQt6 / QtOpenGL）**
  - 无边框、**不抢焦点**（`WindowDoesNotAcceptFocus` + `WA_ShowWithoutActivating`）透明窗口，支持 **全屏应用自动避让**（`autoHideFullscreen` 默认开启）、**多屏拖拽与混合 DPI 缩放**（`GetDpiForWindow`）及自适应帧率与输入轮询节流：休眠 `4 fps` / 静置 `5 fps` / 微动作与提醒 `16 fps` / 活跃输入 `60 fps`；按键轮询 `20/60/120/300 ms`。
  - 支持全局快捷键、仅在 Antigravity 前台显示、挤边探头模式与独立配额气泡弹窗（`desktop/quota_bubble_popup.py`）。
  - 提供可选的 Windows 开机自启脚本（`npm run startup:install` / `npm run startup:uninstall`，支持 `--with-pet` 与 `--pet-only`）。
- **VS Code 侧边栏状态页**
  - 轻量 Activity Bar 视图与 Webview 状态面板（`src/extension.ts`、`media/panel.html`），避免在扩展 Webview 中重复加载重型渲染资源。

## 目录结构

```text
gemini-cat-powertools/
├── assets/
│   ├── icon-128.png                # VS Code 扩展图标（源自 avatar）
│   └── rig-sources/
│       ├── v6-adult/               # 活跃的星穹礼服母图（用于重建图集）
│       └── v6-adult-jk/            # 活跃的星穹 JK 母图（用于重建图集）
├── desktop/                        # Windows PyQt6 / QtOpenGL 模块化桌面悬浮宠（19+ .py）
│   ├── gemini_cat_pet.py
│   ├── pet_core.py / pet_platform.py / pet_simulation.py
│   ├── pet_mesh_{renderer,deformer,gpu,software}.py / pet_moc3_adapter.py
│   ├── pet_overlays{,_arms,_hud,_stage}.py
│   ├── pet_menu.py / pet_wardrobe.py / pet_roam_window.py / pet_owner_style.py
│   ├── quota_bubble_popup.py
│   └── requirements.txt
├── docs/
│   └── preview.png                 # 离屏 QtOpenGL 8 宫格预览图
├── hooks/
│   └── task-complete-hook.mjs      # Agent 任务完成与开销统计钩子
├── media/                          # 运行时轻量化 WebP 图集、规则与前端脚本
│   ├── floatingOverlay.js
│   ├── live2dRig.js
│   ├── menuSpec.json
│   ├── sharedRules.json
│   └── i18n.json
├── scripts/
│   ├── deploy-antigravity-plugin.mjs
│   ├── build_v6_rig.py
│   ├── build_avatar.py
│   ├── install-startup.mjs
│   └── uninstall-startup.mjs
├── sidecar/                        # 本地 HTTP Sidecar（仅监听 127.0.0.1）
│   ├── server.mjs
│   ├── nativeOverlayHost.mjs
│   ├── ownerStyle.mjs
│   ├── quotaWatcher.mjs
│   └── telemetry.mjs
├── src/extension.ts                # VS Code 扩展入口
└── tests/                          # Node 与 Python 单元测试
```

## 快速开始

### 环境要求

- **Node.js** `>= 20`（已在 `v24` 验证）
- **Python** `>= 3.10`（已在 `3.12` 验证）
- **操作系统**：Windows（桌面悬浮宠、全局按键监听与开机自启脚本）；TypeScript 编译与 Node 测试支持跨平台运行。

### 1. 安装依赖

```powershell
git clone https://github.com/pchammy/gemini-cat-powertools.git
cd gemini-cat-powertools
npm ci
python -m pip install -r desktop/requirements.txt
```

### 2. 编译与运行测试

```powershell
npm run compile
npm test
npm run test:py
Get-ChildItem desktop/*.py | Sort-Object Name | ForEach-Object { $_.FullName } | ForEach-Object { python -m py_compile $_ }
```

> **Windows PowerShell 5.1 提示**：若策略拦截 `npm.ps1`，请改用 `npm.cmd`。

### 3. 启动桌面悬浮宠

```powershell
# 后台无控制台启动
npm run pet

# 前台调试启动
npm run pet:fg
```

### 4. 部署到 Antigravity 插件目录

```powershell
npm run deploy:agy
```

脚本会把精简后的运行时文件部署到 `%USERPROFILE%\.gemini\config\plugins\gemini-cat-powertools\`（自动排除 `agents/`、`rig-sources/`、`exports/` 及已废弃的历史资产）。

可选：安装或移除 Windows 开机自启配额监控守护脚本：

```powershell
npm run startup:install
npm run startup:uninstall
```

### 5. 打包 VS Code 扩展（可选）

```powershell
npm run package
```

## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+Alt+Shift+T` | 锁定位置（鼠标穿透） |
| `Ctrl+Alt+Shift+D` | 切换专注模式（勿扰） |
| `Ctrl+Alt+Shift+B` | 任务 / USD 账单气泡 |
| `Ctrl+Alt+Shift+K` | 切换键盘条模式 |
| `Ctrl+Alt+Shift+F` | 切换取景（全身 / 半身 / 头像 / 胶囊） |
| `Ctrl+Alt+Shift+S` | 挤到底边探头模式 |
| `Ctrl+Alt+Shift+G` | 晚安总结 |
| `Alt+1` / `2` / `3` / `4` | 切换表情（自然 / 开心 / 眯眼 / 慵懒） |

右键菜单提供三档尺寸预设（`75%` / `90%` / `110%`）、互动动作、场景切换、双语切换以及隐私说明入口。

## 隐私说明与 CDP 风险提示

- **本地回环监听**：`sidecar/server.mjs` 仅绑定 `127.0.0.1`，并支持 `X-Sidecar-Token` / `ANTIGRAVITY_SIDECAR_UI_TOKEN` 鉴权。
- **本地按键监听**：仅在受允许的 IDE 前台窗口（Antigravity / VS Code / Cursor）内驱动按键动画与频次统计，不记录、不缓存、也不在桌宠下方显示明文输入字符或上传按键内容。
- **CDP 页面注入（高级机制）**：页面内浮层通过本地 Chromium CDP 向匹配 `media/sharedRules.json` 中 `hubPathPattern` 的主站页面注入 Shadow DOM 脚本（不注入第三方站点或子 iframe）。若你的团队安全策略禁止本地调试端口，请关闭页面内浮层并使用桌面悬浮宠模式。
- **对话记忆与风格镜像（默认关闭 · 可选开启）**：默认 `ownerStyle.enabled: false`。主动开启后仅在本地增量读取**用户消息**（自动剔除代码块、行内命令、URL、标签与疑似密钥），不记录助手回复或工具输出，结果原子写入本机 `owner-style.json` 与可编辑的 `catgirl-persona.md`，可随时一键关闭或清空。
- **可选 AI 深度风格提炼（默认关闭）**：`aiDistillEnabled: false` 与 `autoDistillEnabled: false` 均默认关闭。支持 `aiProtocol`（`auto` / `gemini` / `openai`），兼容 Gemini、OpenAI `/v1/chat/completions` 与本地 Ollama `/api/chat`（如 `qwen2.5:7b`）。仅开启 `aiDistillEnabled` 时**仅限手动点击并二次确认后调用**；只有同时显式开启 `autoDistillEnabled`（远程接口须为白名单 `https://` 域名并配置独立保存在已忽略 `owner-style-secret.json` 的 API Key，永不在 GET 回显；回环地址 `127.0.0.1` / `localhost` / `::1` **默认拒绝**，仅在显式设置 `GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1` 时放行无密钥 / `http://` 测试或本地 Ollama），才会在每累积满 `15` 条新用户消息（受冷却与每日上限 `aiDailyCap: 5` 约束）时携带最近最多 `40` 条脱敏短句自动调用（预估约 `1,000–2,500 tokens/次`）。

## 已知局限说明

- **配额数据源依赖**：双弧配额环与额度提醒依赖外部插件 `agy-powertools` 生成的 `quota-samples.json`（可通过环境变量 `AGY_QUOTA_SAMPLES_PATH` 覆盖路径）；缺少该数据源时配额百分比显示为不可用（`N/A`）。
- **费用气泡为预设估算**：美元花费依据 `media/pricingTable.json`（JS 与 Python 共用 SSOT）精确匹配单价预设估算，**不等同于真实账单**；未识别或 `auto` 模型不会跨代强并，会明确标注 `估算 · 默认费率` 并回退套用 `Gemini 2.5 Pro` 默认单价。
- **代码维护现状**：网页浮层与桌面宠分别维护渲染与交互逻辑，部分核心文件（如 `media/floatingOverlay.js`、`desktop/pet_core.py`、`desktop/pet_overlays.py` 等）体积较大，后续需分阶段模块化拆分。

## 重建美术图集（可选）

仓库保留了活跃的 `assets/rig-sources/v6-adult/` 与 `assets/rig-sources/v6-adult-jk/` 母图（已退役的 `v4` / `v6-chibi` 仅归档于已被 `.gitignore` 忽略的本地 `_archive_refs/`，不再纳入 Git 跟踪）：

```powershell
python -m pip install opencv-python-headless
python scripts/build_v6_rig.py
python scripts/build_avatar.py
```

如需离屏渲染预览图检查画面质量：

```powershell
python desktop/qa_capture_pet.py --out docs/preview.png
```

## 参与贡献、协议与免责声明

- 欢迎阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)、[CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) 与 [SECURITY.md](./SECURITY.md)。
- 历史变更见 [CHANGELOG.md](./CHANGELOG.md)。
- **源代码协议**：本项目原创源代码、脚本与文档基于 [MIT License](./LICENSE) 开源。
- **第三方依赖协议**：详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。仓库**不捆绑**第三方依赖二进制；`desktop/` 运行时依赖的 `PyQt6` 为 **`GPL-3.0-only`**（商业/闭源打包分发需遵守 GPLv3 或向 Riverbank 获取商业授权，亦可评估迁移至 LGPLv3 的 `PySide6`）。`media/live2dRig.js` 为自写零依赖渲染器，不包含 Live2D Cubism SDK 或 `.moc3` 模型。
- **美术资产来源说明**：`assets/rig-sources/v6-adult/`、`assets/rig-sources/v6-adult-jk/` 及衍生运行时图像（头像、图集、道具与漫游帧）由维护者使用 **AI 图像生成工具**（如 Gemini / Nano Banana）生成并人工筛选与后期处理；鉴于各司法辖区对 AI 生成内容的版权规定与服务条款不同，这些图像不作为传统人类原创作品纳入 MIT 授权承诺，仅按现状（AS IS）随项目提供，商业再分发前请自行核验适用条款或替换为自有素材。
- **商标与非官方声明**：本项目为独立、非官方的社区项目，与 Google LLC、Anthropic PBC、Live2D Inc.、Microsoft Corporation 无任何从属、背书或赞助关系；文中提及的 `Gemini`、`Google`、`Antigravity`、`Claude`、`Live2D`、`Cubism`、`VS Code` 等名称及商标均归各自权利人所有。
