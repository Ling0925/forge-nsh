# Forge NSH

Forge NSH 是一个融合 **Herdr 多 Agent 常驻编排底座** 与 **T3 Code 收件箱式线程工作台形态** 的 NSH Web 工作台：单进程协同内嵌的 Forge Core、POSIX PTY 守护进程、Git Worktree 交付服务与本地编排控制面，默认监听局域网 **21888** 端口。

架构规划见 [`docs/HERDR_T3_DESIGN.md`](docs/HERDR_T3_DESIGN.md)，极简界面设计规范见 [`docs/DESIGN.md`](docs/DESIGN.md)。

## 核心能力

### 命令中心与响应式工作台

- **4 态收件箱与分组分诊**：统一汇总 `blocked > working > done > idle` 四态注意力与工作区状态冒泡（Roll-up），侧边栏按 `进行中`、`过去 7 天`、`以往的对话` 三组归类，支持实时搜索与草稿筛选胶囊、批量`标记已处理` / `忽略` / `稍后提醒` 分诊动作、线程置顶及实时 `+N -M` 代码变更徽标。
- **持久化草稿与 3 档响应式布局**：每条线程自动保留独立持久化草稿；工作台按视口宽度自适应 `compact` / `medium` / `wide` 三档响应式抽屉，配合全局 Toast 反馈条、快捷键速查（`⌘/`）、线程切换（`⌘[` / `⌘]`）、全仓库模糊文件跳转（`⌘P`）与 `⌘K` 全局命令面板。
- **多工作区与 Git Worktree 隔离**：支持共享工作区、自动建分支的独立 **Git Worktree**（含分支冲突锁与 Worktree 总览/清理）及无 Git 包袱的临时 **Scratch** 线程，并可多模型并行发起任务。

### 对话流、代码审阅与行级引用

- **对话内搜索与富交互消息**：支持对话内搜索（`⌘⇧F`）与键盘逐条导航、可点击实时链接，代码块支持一键复制、引用及在分屏终端运行；输入框提供 17 个斜杠命令（`/plan` `/build` `/model` `/effort` `/perm` `/find` `/clear` `/copy` `/history` `/open` `/compact` `/fork` `/review` `/files` `/agents` `/term` `/new`）、`.gitignore` 感知 `@` 文件模糊引用、文件/图片拖拽上传（DropZone）、内联模型选择与 **Reasoning Effort** 切换、实时上下文用量（`Ctx`）、失败轮次一键重试、点击工具改动直达 Diff、运行中 `Steer`/`Queue` 干预与 `⌘↵` 后台提交并开新草稿。
- **4-Tab 审阅抽屉与全栈交付**：右侧抽屉提供 `变更` / `文件` / `代理` / `信息` 四个标签页（含估算费用与 Worktree 管理），内置实时 Git Diff（NSH 原生 `DiffView` + Hunk 跳转）、提交历史 Diff、按文件勾选提交、Conventional Commit 消息生成、新建分支 / Pull / Stash & Pop / Push / PR 实时状态与 CI 检查、Checkpoints 回滚，以及 `文件` 抽屉内嵌代码编辑与保存。
- **行级代码引用与安全确认**：支持在 Diff 与代码编辑器中框选代码生成行级引用（`@path:Lstart-Lend` / `@ 引用`）直接插入对话；单文件丢弃、关闭终端窗格及审阅抽屉（Inspector）内移除 Worktree 等危险操作统一采用 `InlineConfirm` 行内两步确认，从顶栏或侧边栏移除 Worktree 时则弹出专用的 `RemoveWorktreeDialog` 确认弹窗，降低误操作风险。

### 持久化终端与移动端体验

- **常驻 POSIX PTY 与项目脚本**：后台常驻 POSIX PTY 守护进程，提供 256 KiB RingBuffer 断线回放、增强 4 态探测、多客户端防压扁保护，以及终端命令结束后自动刷新 Git Diff；支持自动探测 `package.json` / `Makefile` 脚本并在终端 Dock 或 `⌘K` 一键拉起持久任务窗格。
- **混合舞台与外部 CLI Agent 托管**：支持 `对话视图` / `分屏终端` / `终端视图` 三种舞台模式（`⌘1` / `⌘2` / `⌘3`）及分屏、缩放、退出一键重启、字号调节与输出复制；无 Forge API Key 时亦可独立运行 `Claude Code`、`Codex`、`OpenCode`、`Forge CLI`、`Shell` 与 `herdr-core (hc)` 远端 SSH 节点。
- **终端转对话与移动端 36px 快捷按键**：支持一键将终端输出交给对话或代理排障（`发到对话` / `让代理排查`），并为触控端提供 36px 快捷按键栏（`Esc`、`Tab`、`Ctrl+C`、`Ctrl+D`、`Ctrl+L`、方向键、`y`、`n`、`↵`）与移动输入栏。

### 主题外观、无障碍与生态设置

- **独立双主题配色**：内置 `默认` 与 `Claude` 两套独立亮/暗主题配色并持久化保存，可在设置页（`通用设置`）、顶栏菜单与 `⌘K` 命令面板中随时切换。
- **WCAG 2.2 AA 无障碍与防误丢保护**：内置统一浮层栈管理、浮层关闭后焦点自动还原、`zh-CN` 语言声明与跳转主内容地标；设置页各标签页提供独立未保存状态提示点，手动刷新时默认保留未保存修改并通过 Toast 提供 `强制刷新` 操作，离开存在未保存修改的设置页时弹出 `放弃未保存的设置？` 确认框。
- **Agent-to-Agent 编排与中文化设置**：提供私有 Unix Socket（`.forge-nsh/control.sock`）、`npm run ctl` CLI 与内置 stdio MCP Server（`node scripts/ctl.mjs mcp`）；设置页涵盖 `模型与来源`、`通用设置`、`超级代理`、`集成与 MCP`、`安全与配对` 五个标签页，支持 Agent Profiles 增删改与一键初始化、MCP/Plugins/Herdr 集成、设备逐个吊销、一键配对链接复制、配对码轮换、HTTPS 反代 Cookie 适配与桌面通知。

## 快捷键

> 说明：以下快捷键中的 `⌘` 在 Windows 与 Linux 上对应 `Ctrl`。

### 导航与视图

| 快捷键 | 说明 |
| --- | --- |
| `⌘K` | 打开全局命令面板 |
| `⌘P` | 快速搜索并打开文件 |
| `⌘⇧P` | 打开待处理看板 |
| `⌘⇧F` | 对话内搜索 |
| `⌘J` | 跳转到下一个待处理事项 |
| `⌘[` / `⌘]` | 切换上一条 / 下一条线程 |
| `Alt+[` / `Alt+]` | 浏览历史后退 / 前进 |
| `⌘B` | 展开或收起侧边栏 |
| `⌘⇧R` | 展开或收起右侧审阅抽屉 |
| `⌘/` | 查看快捷键列表 |

### 输入与线程

| 快捷键 | 说明 |
| --- | --- |
| `⌘L` | 聚焦输入框 |
| `⌘N` | 新建线程（工作树 / 终端 / 临时） |
| `⌘↵` | 后台提交并开启新草稿 |
| `↑ / ↓` | 在输入框中回溯历史提示 |
| `⌘V` | 粘贴截图或图片附件 |

### 快捷审批

| 快捷键 | 说明 |
| --- | --- |
| `⌘⇧Y` | 快捷允许本次审批 |
| `⌘⇧N` | 快捷拒绝当前审批 |

### 混合舞台与终端

| 快捷键 | 说明 |
| --- | --- |
| `⌘1` / `⌘2` / `⌘3` | 切换对话 / 分屏 / 终端视图 |
| `` ⌘` `` | 展开或收起底部终端 |
| `⌘D` / `⌘⇧D` | 向右 / 向下分屏终端 |
| `⌘⇧Z` | 放大或还原当前终端窗格 |
| `⌘⌥[` / `⌘⌥]` | 在分屏终端主 / 副窗格间切换焦点 |

### 上下文快捷键

| 快捷键 | 场景与说明 |
| --- | --- |
| `⌘⇧M` | 在输入框中切换构建 / 规划模式 |
| `Shift+Enter` | 在快速打开文件（`⌘P`）中插入 `@path` 文件引用 |
| `Ctrl+Shift+Esc` 或先按 `Esc` 再按 `Tab` | 移出终端或代码编辑器焦点 |

## 架构

```text
浏览器 / 移动端（NSH 0.7.1 WASM）
  │  HTTP / WebSocket（同源 + 局域网配对 Cookie）
  ▼
Forge NSH Control Plane（scripts/forge-nsh.mjs + server/）
  ├─ 静态托管 .nsh/out/Forge NSH 或 --dev 反代 nsh dev 热重载（/ws）
  ├─ /api/git/* & /api/fleet/*    Git Worktree、Diff、Commit/Push/PR、线程元数据
  ├─ /api/pty/* & /api/pty/ws     POSIX PTY Daemon、RingBuffer、4态探测、/api/fleet/events
  ├─ /api/herdr/*                 可选 herdr-core (hc) 本地/SSH 远端桥接
  ├─ /api/auth/*                  局域网一次性配对码/链接 + HttpOnly Cookie
  ├─ .forge-nsh/control.sock      本地 Agent-to-Agent 控制面（scripts/ctl.mjs & MCP）
  └─ 反向代理 /api/* & /api/events ──▶ Forge Core 子进程（--multi-workspace，127.0.0.1）
```

- **静态压缩、缓存与接口响应**：生产静态托管在启动时预索引静态资源（`scripts/forge-nsh.mjs`），按 `Accept-Encoding` 优先提供预压缩的 `.br` / `.gz` sidecar 文件，并输出弱 `ETag` 与 `304 Not Modified` 协商缓存响应；控制面 JSON API 响应在客户端支持且响应体达到阈值时自动启用 `gzip` 压缩（`server/control-routes.mjs`）。
- **WebSocket 增量重放**：`/api/fleet/events` 支持基于 `cursor` 参数的历史事件增量补发，`/api/pty/ws` 支持基于 `offset` 参数的 RingBuffer 终端输出增量回放，降低断线重连时的全量同步开销。
- **内置 MCP 与并发多路复用**：服务启动后自动向 Forge Core 注册内置 `forge-orchestrator` stdio MCP Server；`scripts/ctl.mjs` 通过长连接在 `.forge-nsh/control.sock` 上并发多路复用 JSON-RPC / MCP `tools/call` 请求。
- `vendor/forge-core` 是固定提交的 Git submodule，本仓不修改其源码。

## 快速开始

要求：Node >=22.23.1 (<23)、pnpm 11.18+、Python 3（标准库 PTY）、已安装的 `nsh` 0.7.1。

```sh
git submodule update --init --recursive
npm run setup      # 安装并构建 vendor/forge-core，并打包 NSH Web UI
npm run smoke      # 临时目录端到端全阶段冒烟（Core/Git/Worktree/PTY/ctl/MCP）
npm run start:dev  # 后台启动热重载服务（推荐开发调试，改代码 ~80ms 无刷新生效）
npm start          # 后台启动静态生产包服务
npm stop           # 停止网关 + Forge Core + NSH Dev
```

常用开发与编排命令：

```sh
npm run check                        # NSH / TypeScript 静态检查
npm test                             # 运行 scripts/test-unit.mjs 中的 30 组单元测试套件（覆盖后端服务及 UI、无障碍与设置契约）
npm run build                        # 构建 Core、打包生产 Web 站点并预压缩静态资源（.br / .gz sidecar）
npm run dev                          # 前台热重载模式
npm run ctl -- ping                  # 检测 control.sock 连通性（支持 --socket / FORGE_NSH_CONTROL_SOCKET）
npm run ctl -- pane ls               # 通过 control.sock 查看活跃终端窗格
npm run ctl -- pane spawn --cmd "..." # 编程式拉起后台终端
npm run ctl -- git status            # 查询当前工作区 Git 状态
npm run ctl -- mcp                   # 以标准 stdio MCP Server 模式运行
```

测试与 CI 工作流：

- **前端测试脚本（14 组）**：`scripts/test-frontend-a11y-primitives.mjs`、`scripts/test-frontend-auth-boot.mjs`、`scripts/test-frontend-composer.mjs`、`scripts/test-frontend-confirmations.mjs`、`scripts/test-frontend-form-field.mjs`、`scripts/test-frontend-hover.mjs`、`scripts/test-frontend-live-region.mjs`、`scripts/test-frontend-refresh.mjs`、`scripts/test-frontend-review.mjs`、`scripts/test-frontend-settings-layout.mjs`、`scripts/test-frontend-shell-connection.mjs`、`scripts/test-frontend-transcript.mjs`、`scripts/test-frontend-triage.mjs` 与 `scripts/test-frontend-unit.mjs`；其中仅 `scripts/test-frontend-unit.mjs` 依赖已构建的 `vendor/forge-core`，其余 13 组纯 TS 套件均可通过 `node --test` 独立运行。
- **GitHub Actions**：`.github/workflows/ci.yml` 包含 `backend-tests`（`npm test`）、`frontend-tests`（通过 `node --test` 独立运行 `a11y-primitives` / `auth-boot` / `composer` / `hover` / `live-region` / `refresh` / `review` / `settings-layout` / `shell-connection` / `transcript` / `triage` 共 11 组前端套件）与 `syntax-check`（`.mjs`、`pty_bridge.py` 及 JSON 配置校验）三个作业；`.github/workflows/auto-merge.yml` 为非草稿 PR 自动开启 squash auto-merge。

常用 CLI 参数与环境变量：

| 参数 | 环境变量 | 说明 |
| --- | --- | --- |
| `--host` | `FORGE_NSH_HOST` | 监听主机地址（默认主局域网 IPv4） |
| `--port` | `FORGE_NSH_PORT` | 监听端口（默认 `21888`，范围 `1024..65535`） |
| `--workspace` | `FORGE_NSH_WORKSPACE` | 默认工作区目录 |
| `--run-dir` | `FORGE_NSH_RUN_DIR` | 运行时目录（默认 `./.forge-nsh`） |
| `--forge-home` | `FORGE_HOME` | Forge Core 数据与配置目录（默认 `<run-dir>/home`） |
| `--dev` | `FORGE_NSH_DEV=1` | 启用 `nsh dev` 热重载反代模式 |
| `--single-workspace` | `FORGE_NSH_SINGLE_WORKSPACE=1` | 禁用 Forge Core 多工作区模式 |
| `--super-agent` | `FORGE_NSH_SUPER_AGENT=1` | 启动时启用超级代理模式 |
| `--no-pairing` | `FORGE_NSH_NO_PAIRING=1` | 关闭局域网配对鉴权 |
| `--trust-proxy-tls` | `FORGE_NSH_TRUST_PROXY_TLS=1` | 信任反代 `X-Forwarded-Proto: https` 以签发 `Secure` Cookie |
| `--public-origin` | `FORGE_NSH_PUBLIC_ORIGIN` | 声明公网/反代访问 Origin（启用后强制配对并加入 Origin/CSP 白名单） |
| `--socket` | `FORGE_NSH_CONTROL_SOCKET` | 指定 `scripts/ctl.mjs` 连接的 `control.sock` 路径 |

## 安全说明

- 本机回环（`127.0.0.1`、`::1`、`localhost`）默认免配对；**但配置了 `--public-origin` 或 `FORGE_NSH_PUBLIC_ORIGIN` 时回环免配对不生效**，仍会强制要求配对鉴权；
- 监听局域网 IP 或启用公网 Origin 时默认启用**一次性配对链接 / 6 位配对码**，兑换 `HttpOnly; SameSite=Strict` 会话 Cookie（可在 `设置 → 安全与配对` 管理与吊销全部设备），并内置按 IP 滑动窗口限流（触发 `429` 与 `Retry-After`）及全局连续失败自动轮换配对凭据；
- 运行时加固：`.forge-nsh/` 运行目录强制 `0700` 权限，`control.sock` 绑定时使用 `0177` umask 并设为 `0600`，`service.log` 为 `0600` 权限且不写入配对密钥（仅写入 `0600` 权限的 `service.pid`）；外部链接校验仅放行 `http:` / `https:` 协议；静态文件与 `.br`/`.gz` sidecar 均经 `realpath` 根目录边界校验；File API 在 `rootPath` 与相对文件路径上均拒绝访问 `.git` 元数据路径段；托管 Git Worktree 清理受叶子路径深度与 `realpath` 双重约束；PTY 进程与项目脚本执行均通过严格校验后的 `argv` 参数数组启动（校验 `package.json` / `Makefile` 脚本名，避免 shell 注入）；
- 如需跨网远程访问，请通过 Tailscale / WireGuard / HTTPS 反向代理接入，勿将明文 HTTP 直接暴露公网。

日志与运行文件位于 `./.forge-nsh/`（不会提交至 Git）。
