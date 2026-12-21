# Forge NSH

Forge NSH 是一个融合 **Herdr 多 Agent 常驻编排底座** 与 **T3 Code 收件箱式线程工作台形态** 的 NSH Web 工作台：单进程协同内嵌的 Forge Core、POSIX PTY 守护进程、Git Worktree 交付服务与本地编排控制面，默认监听局域网 **21888** 端口。

架构规划见 [`docs/HERDR_T3_DESIGN.md`](docs/HERDR_T3_DESIGN.md)，极简界面设计规范见 [`docs/DESIGN.md`](docs/DESIGN.md)。

## 核心能力

- **Inbox-First 命令中心与响应式布局（T3 Code × Herdr 4 态冒泡）**：统一汇总 `blocked > working > done > idle` 四态注意力，侧栏按 3 桶分组（`进行中` / `过去 7 天` / `以往的对话`），支持工作区状态冒泡（Roll-up）、侧栏实时 `+N -M` 代码变更徽标、实时过滤与草稿过滤胶囊、线程置顶、批量`标记已处理`、`忽略`/`稍后提醒`、全局 Toast 反馈条、3 档响应式抽屉布局（`compact` / `medium` / `wide`）、独立的 `默认`/`Claude` 亮暗主题预设、WCAG 2.2 AA 无障碍支持（键盘焦点恢复与跳转至主内容导航），以及快捷键速查（`⌘/`）、线程切换（`⌘[` / `⌘]`）、全仓库模糊文件跳转（`⌘P`）与 `⌘K` 全局命令面板。
- **多工作区 + Git Worktree 隔离 + 全栈审阅交付闭环**：支持共享工作区、自动建分支的独立 **Git Worktree**（含分支冲突锁与 Worktree 总览/清理）及无 Git 包袱的 **Scratch** 线程；内置多模型并行发起、实时 Git Diff（NSH 原生 `DiffView` + Hunk 跳转）、**提交历史（History）Diff 检视**、Diff 与编辑器选区行级引用（`@path:Lstart-Lend` / `@ 引用`）、按文件勾选提交、自动生成 Conventional Commit 消息、单文件丢弃等危险操作的内联两步确认（`InlineConfirm`）、**新建分支 / Pull / Stash & Pop / Commit & Push / Open PR 实时状态与 CI 检查**、Checkpoints 回滚，以及 `文件` 抽屉内嵌代码编辑与保存。
- **持久化混合终端、项目脚本执行器与移动端交互（Herdr 底座）**：后台常驻 POSIX PTY + 256 KiB RingBuffer 断线回放 + 增强 4 态探测器 + 多客户端宽屏防压扁保护 + 终端完成自动触发 Git Diff 脉冲刷新；自动探测 `package.json` / `Makefile` 脚本并在终端 Dock / `⌘K` 一键拉起持久任务窗格；支持 `对话视图` / `分屏终端` / `终端视图`（`⌘1`/`⌘2`/`⌘3`）、分屏/缩放、退出一键重启、字号调节、输出复制、终端到对话一键交接（`发到对话` / `让代理排查`）与移动端 36px 快捷按键栏（`Esc`/`Tab`/`Ctrl+C`/`Ctrl+D`/`Ctrl+L`/方向键/`y`/`n`/`↵`），并可在无 Forge API Key 时独立运行 `Claude Code`、`Codex`、`OpenCode`、`Forge CLI`、`Shell` 与 `herdr-core (hc)` 远端 SSH 节点。
- **对话流交互与结构化执行**：支持每线程持久化独立草稿、对话内搜索（键盘快速跳转）、可点击实时链接与代码块复制/引用/在分屏终端运行、斜杠命令（`/plan [消息]` `/build [消息]` `/model [名称]` `/effort [级别]` `/perm [权限]` `/find [关键词]` `/clear` `/copy` `/history` `/open` `/compact` `/fork` `/review` `/files` `/agents` `/term` `/new`）、全仓库 `.gitignore` 感知 `@` 文件模糊引用、**文件/图片拖拽上传（DropZone）**、内联模型选择与 **Reasoning Effort** 切换、实时上下文用量（`Ctx`）、失败轮次一键重试、点击工具改动直达 Diff、运行中 `Steer`/`Queue`、`⌘↵` 后台提交并开新草稿，以及右侧 4-Tab 抽屉（`变更` / `文件` / `代理` / `信息`，含估算费用与 Worktree 管理）。
- **Agent-to-Agent 编排闭环 & 生态设置**：提供私有 Unix Socket（`.forge-nsh/control.sock`）、`npm run ctl` CLI（`pane ls/spawn/send/read/wait/restart/kill`、`git status`、`herdr`）与内置 stdio MCP Server（`node scripts/ctl.mjs mcp`）；设置页内置 **模型与来源 / 通用设置（含 `默认`/`Claude` 主题预设切换）/ 超级代理（支持 Agent Profiles 增删改与一键初始化）/ 集成与 MCP（MCP + Plugins + Herdr）/ 安全与配对（设备列表逐个吊销、一键配对链接复制、单独轮换配对码、HTTPS 反代 Cookie 适配与桌面通知）**，并在关闭设置时提供未保存更改放弃保护（`放弃未保存的设置？`）。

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

- `vendor/forge-core` 是固定提交的 Git submodule，本仓不修改其源码。

## 快速开始

要求：Node 22.23.x、pnpm 11.18+、Python 3（标准库 PTY）、已安装的 `nsh` 0.7.1。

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
npm test                             # 运行后端探测器、鉴权与 FleetStore 单元测试
npm run build                        # 构建 Core + 打包生产 Web 站点
npm run dev                          # 前台热重载模式
npm run ctl -- pane ls               # 通过 control.sock 查看活跃终端窗格
npm run ctl -- pane spawn --cmd "..." # 编程式拉起后台终端
npm run ctl -- git status            # 查询当前工作区 Git 状态
npm run ctl -- mcp                   # 以标准 stdio MCP Server 模式运行
```

常用环境变量与参数：`--host` / `FORGE_NSH_HOST`、`--port` / `FORGE_NSH_PORT`、`--workspace` / `FORGE_NSH_WORKSPACE`、`--dev` / `FORGE_NSH_DEV=1`、`--single-workspace`、`--no-pairing` / `FORGE_NSH_NO_PAIRING=1`、`FORGE_HOME`。

## 安全说明

- 本机回环（`127.0.0.1`）默认免配对；
- 监听局域网 IP 时默认启用**一次性配对链接 / 6 位配对码**，兑换 `HttpOnly; SameSite=Strict` 会话 Cookie（可在 `设置 → 安全与配对` 管理与吊销全部设备）；
- 如需跨网远程访问，请通过 Tailscale / WireGuard / HTTPS 反向代理接入，勿将明文 HTTP 直接暴露公网。

日志与运行文件位于 `./.forge-nsh/`（不会提交至 Git）。
