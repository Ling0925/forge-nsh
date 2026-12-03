# Forge NSH 演进规划与架构设计：Herdr 编排底座 × T3 Code 工作台形态

> **文档状态**：已实施完成（Phase 1–4 全部落地并通过端到端验证）  
> **适用仓库**：`forge-nsh`（前端基于 NSH 0.7.1，内嵌 `vendor/forge-core` submodule）  
> **关联规范**：视觉与交互细则以 [`docs/DESIGN.md`](./DESIGN.md) 第 1–5 节为准；`vendor/forge-core` 保持只读固定 submodule，不直接修改其源码。

---

## 1. 产品愿景与特性融合

### 1.1 一句话定位

将 `forge-nsh` 从「单工作区 Forge 对话 PoC」演进为 **「以 Herdr 为多 Agent 常驻编排底座、以 T3 Code 为收件箱式线程展示形态、以 Forge Core 为结构化执行内核」的下一代 Agent Web 工作台**。

- **为什么取 Herdr 的底座**：AI 编码已从「单会话对话」演进为「多 Agent 长时间异步并行」。传统 Web Chat 刷新即丢现场，传统 tmux 格栅则需要人肉逐个窗口巡检谁卡住了。Herdr 的核心价值在于：**后台常驻 Daemon、跨引擎统一纳管（含外部 CLI Agent 与交互终端）、4 态自动感知与工作区状态冒泡、以及 Agent-to-Agent 编排原语**。
- **为什么取 T3 Code 的形态**：在 Web 与多端（桌面/平板/手机）场景下，平铺终端格栅认知负荷过高。T3 Code 的核心价值在于：**Inbox 收件箱式任务聚合、以 Thread 为核心工作单元、Git Worktree 天然隔离并行任务、结构化对话 + 实时 Diff / 一键 PR 交付闭环、以及极速响应的命令中心体验**。
- **为什么依托 Forge NSH + Forge Core**：
  - `vendor/forge-core` **已经内置**了大量高阶能力（多工作区、输入队列、运行中插话 `steerRun`、文件检查点与回滚、Sub-agent 树与 Advisor 答疑、Git Worktree、Super-agent Router/Worker、MCP/Plugins、Usage 统计），目前 `forge-nsh` 仅暴露了不到 15%；
  - `nsh 0.7.1`（`nsh/base`）**原生提供** `Terminal`、`DiffView`、`DockArea`、`ResizablePanelGroup`、`Tree`、`Editor`、`Command`、`Tabs` 等桌面级组件，使我们无需拼接重型前端框架即可在浏览器 WASM 端实现原生级交互流畅度。

### 1.2 三方特性融合矩阵

| 维度 | Herdr 特性（引擎与编排） | T3 Code 特性（形态与交互） | Forge NSH 融合目标设计 |
| --- | --- | --- | --- |
| **运行生命周期** | 后台 Daemon 持久化；断网/关页面/切设备不中断 | 本地 Server + 多端瘦客户端同步（桌面/Web/移动） | Gateway 升级为常驻 Control Plane，统一持久化 Forge Run 与 PTY 会话，重连带 cursor / scrollback 回放 |
| **导航与状态治理** | 4 态自动追踪（`working`/`blocked`/`done`/`idle`）+ Workspace 状态冒泡 | Inbox 收件箱式侧栏、`Settle`/`Snooze` 归档、Scratch 临时线程 | **Attention Inbox（置顶需关注项）+ Workspace 分组树（状态冒泡）**，支持一键 Settle / Snooze |
| **任务隔离** | Workspace → Tab → Pane 分层容器 | 每条 Thread 可选独立 **Git Worktree** + 防分支冲突锁 | 新建 Thread 一键选择「共享工作区 / 新建 Worktree / Scratch」，提供 Branch Collision Guardrail |
| **Agent 引擎** | BYOS 纳管任意 CLI Agent（Claude Code / Codex / OpenCode / Shell） | 统一控制面桥接本地已登录的 CLI 工具 | **双模引擎**：原生 Forge Core Thread（结构化流）+ PTY Thread（托管任意 CLI Agent / Shell）+ 混合 Dock 终端 |
| **执行与干预** | 终端直接交互 + `hc send/read/wait` 编程控制 | 审批卡、运行中 Steer 纠偏、Follow-up 队列、`Cmd+Enter` 后台提交 | Forge Thread 原生接入 `steerRun` / `enqueueInput` / 审批卡；PTY Thread 原生交互 + 识别阻塞提示并冒泡至 Inbox |
| **代码审阅与交付** | 辅助 Pane 查看日志与脚本输出 | 内置统一 Visual Diff + 一键 Commit / Push / PR | 右侧 Review 抽屉内置 NSH `DiffView` + Forge Checkpoints 回滚 + 一键 Commit/Push/PR & Super-agent Outbox 审批 |
| **多 Agent 协作** | Agent 调起子 Agent、读日志、等待完成 | 多模型并行对比发起 | 融合 Forge Sub-agent / Advisor / Super-agent 与本地 `forge-nsh ctl` 编排原语，在右侧 `Agents` 视图展示拓扑 |
| **界面美学** | 高效多窗格操作与快捷键 | 极简、高性能、无重 IDE 臃肿感 | 严格遵守 `docs/DESIGN.md`：90% 中性色 + ≤10% 单强调色、Geist 字体、Reicon、单层表面、按意图显隐 |

### 1.3 硬性工程约束

1. **不动 `vendor/forge-core`**：所有新增能力分为两类——直接消费 `forge-core` 既有 RPC/Event，或在 `forge-nsh` 自身的 Control Plane 服务层（`server/`）作为同进程/Sidecar 扩展实现。
2. **默认零外部重依赖**：默认开箱即用（Node 22 + 本地 Git + 内置 PTY Runtime）；如果宿主机安装了 `herdr-core` (`hc`) 或 `gh` CLI，自动探测并解锁增强能力（如桥接远端 SSH 节点、一键创建 GitHub PR）。
3. **安全边界同步升级**：一旦引入持久化 PTY 与 Git Push，不可再停留在裸奔的 trusted-LAN 模式；必须在 Phase 3 引入设备配对 / Session Cookie 认证（见第 4.5 节）。

---

## 2. 核心领域模型（Domain Model）

为了同时表达 Herdr 的「多工作区多终端」与 T3 Code 的「线程级任务」，我们引入统一、扁平的四层领域模型：

```mermaid
flowchart LR
  Host["Host\n(Local / Remote SSH)"] --> WS["Workspace\n(Git Repo / Scratch)"]
  WS --> Thread["Thread\n(核心任务单元)"]
  Thread --> Worktree["Worktree Context\n(Shared / Isolated / None)"]
  Thread --> Forge["Forge Session\n(结构化对话 + Sub-agents)"]
  Thread --> Panes["PTY Panes (0..N)\n(CLI Agent / Shell / Server)"]
```

### 2.1 实体定义

- **Host（执行节点）**：
  - Phase 1–3 默认为 `local`（本机 Control Plane）。
  - Phase 4 预留 `remote`（通过 SSH / `herdr-core` 远端节点或远端 `forge-core` host），统一呈现在同一工作台中。
- **Workspace（工作区）**：
  - 对应一个本地目录（Git 仓库或普通目录），加上系统内置的 `Scratch` 虚拟工作区（映射到 `.forge-nsh/scratch/<thread-id>`，用于 T3 Code 风格的临时无包袱任务，删除 Thread 不删磁盘文件）。
  - 持有 **Roll-up Status（冒泡状态）** 与未处理计数，帮助用户在一眼扫过侧栏时瞬间定位哪个项目需要介入。
- **Thread（线程 — 一等工作单元）**：
  - 用户在 UI 中操作的核心对象，分为三种执行模式：
    1. **`forge`（原生结构化模式）**：绑定一个 Forge Core `sessionId`，拥有完整的结构化 Transcript、Tool 折叠证据、Plan、Checkpoints、Sub-agents、Input Queue。
    2. **`pty`（Herdr 终端/CLI Agent 模式）**：主视图为一个或多个持久化 PTY Pane（运行 `claude`、`codex`、`opencode`、`forge-cli` 或普通 Shell），但外层依然拥有 T3 Code 的 Thread 元数据、Worktree 隔离、Git Diff 审阅和 Inbox 生命周期。
    3. **`hybrid`（混合模式 — 推荐默认）**：以 `forge` 为主舞台，同时在底部或侧边 Dock 附着 1..N 个与当前 Worktree 绑定 `cwd` 的持久化 PTY Pane（用于跑 Dev Server、单测或临时切入 CLI 调试）。
- **Pane（终端窗格）**：
  - 对应后台 Daemon 中的一个真实 PTY 实例，具备独立 `paneId`、进程树、`cwd`、环形滚动缓冲（RingBuffer）、窗口尺寸 `(cols, rows)` 与状态探测器。

### 2.2 Herdr 4 态统一状态机与冒泡规则

所有异步实体（Forge Session、Sub-agent、Super-agent WorkItem、PTY Pane）全部归一化为 **4 种用户可行动状态**，按紧急程度严格排序：

| 优先级 | 统一状态 | 语义 | Forge Core 来源映射 | PTY / CLI Agent 来源映射 | 视觉表达（遵守 90/10 原则） |
| --- | --- | --- | --- | --- | --- |
| **1（最高）** | **`blocked`** | **需人工介入** | `status === "awaiting_approval"`；或存在未回复的 `advisorRequests`；或关联 WorkItem 有 pending `outbox` / `suggestion`；或队列 `paused/blocked`；或 `failed`/`interrupted` | PTY 探测器识别到交互确认提示（如 `[y/N]`、权限弹窗、Claude/Codex 确认框）或进程非零退出待查 | 强调色/语义警示点 + 明确动词标签（如 `Approve` / `Answer` / `Failed`）+ 置顶 Inbox |
| **2** | **`working`** | **后台执行中** | `status === "running"`；或存在活跃 Sub-agent / 后台 `async_task` | PTY 存在活跃前台子进程（非裸 Shell）且近期有输出/CPU 活动 | 强调色呼吸微点 + 当前动作单行摘要（工具名或前台命令名） |
| **3** | **`done`** | **已完成待审阅（Unsettled）** | `status === "completed"` 且 `updatedAt > lastSettledAt`（用户尚未确认或审阅变更） | CLI Agent 回到空闲输入提示符，或命令退出码 `0`，且尚未被用户 `Settle` | 中性深色实心点 + 变更统计（如 `+42 -12`），保留在 Inbox「Ready to review」区 |
| **4（最低）** | **`idle`** | **空闲 / 已确认（Settled）** | `status === "idle"`，或已完成且用户已点击 `Settle`，或已 `Snooze` / `archived` | 裸 Shell 空闲且无未读完成事件，或已 `Settle` | 无点或极淡中性点，从 Inbox 收起，保留在所属 Workspace 下 |

**状态冒泡（Roll-up）规则**：
- `Thread.attentionState = maxPriority(forgeSessionState, ...subAgentStates, ...paneStates)`
- `Workspace.attentionState = maxPriority(...activeThreads.map(t => t.attentionState))`
- **T3 Code 生命周期动作**：
  - **Settle（确认归档）**：标记当前 `done` 线程已审阅（写入 `lastSettledAt`），移出活跃 Inbox；一旦该线程产生新输出或新审批，自动重新浮出。
  - **Snooze（稍后提醒）**：暂时移出 Inbox 直到指定时间或状态变为 `blocked`。
  - **Auto-Settle**：当关联 PR 合并、Worktree 清理或连续 N 天无活动时自动转为 `idle`。

---

## 3. 信息架构与界面设计（T3 Code 形态 × `docs/DESIGN.md`）

### 3.1 总体布局（桌面端三栏可调 + 底部按需终端 Dock）

利用 NSH 0.7.1 原生的 `DockArea` 与 `ResizablePanelGroup`，实现 **可拖拽调宽、可边缘折叠、宽窄自适应** 的单层表面命令中心：

```text
+---------------------------------------------------------------------------------------------------+
| [≡]  [Workspace / Branch ▾]   Thread 标题          [Chat | Term | Split]   [Diff +42 -12] [⋯]     |
+---------------------+---------------------------------------------------+-------------------------+
|                     |                                                   | Changes | Files | Agents|
|  INBOX (3)          |  [Plan: 2/4 步完成 ▾]  [Worktree: feat/pty-hub]    |-------------------------|
|  ● [Approve] 修复鉴权|                                                   | ● src/server/pty.ts +31 |
|  ◌ [Working] 迁移UI |  User: 把 PTY 守护进程和状态探测接进来               | ● src/store.ts      +11 |
|  ● [Done]   单测补充 |                                                   |                         |
|                     |  ▸ 4 steps · 2 files · +42 -12 · 6.4s             | [Split | Unified] [回滚] |
|  WORKSPACES     [+] |  Assistant: 已完成以下改动...                       |  @@ -12,4 +12,18 @@     |
|  ▾ forge-nsh    ● 2 |                                                   |   - old line            |
|    ● 修复鉴权  wt    |  +---------------------------------------------+  |   + new line            |
|    ◌ 迁移UI   wt    |  | [Approval] bash: git worktree add ...       |  |                         |
|    · 架构讨论        |  |               [Deny] [Approve] [Auto]       |  |                         |
|  ▸ forge-core   ·   |  +---------------------------------------------+  |                         |
|  ▸ Scratch      ·   |                                                   |                         |
|                     |  +---------------------------------------------+  |                         |
|                     |  | Queue (1): "补完 smoke test 后发 PR" [暂停]   |  |                         |
|                     |  | Message or steer running agent...           |  |                         |
|                     |  | [Auto|Ask|Read] [Model ▾] [⌘↵ 后台] [Send]  |  |                         |
|                     |  +---------------------------------------------+  |                         |
|                     +---------------------------------------------------+                         |
|                     | Terminal Dock (可折叠/分屏)  [+ Pane] [Split] [⤢] | [Commit & Push] [PR ↗]  |
|                     | > claude / vitest --watch (NSH native Terminal)   |                         |
+---------------------+---------------------------------------------------+-------------------------+
| ● Live · 2 working · 1 blocked (⌘J 跳转下一个待处理)         ⌘K 命令面板 | Settings                |
+-------------------------------------------------------------------------+-------------------------+
```

> **紧凑/移动端布局（`< 600px`，如手机巡检与审批）**：
> - `DockArea` 自动切为紧凑模式：左侧 Inbox/Workspaces 变为左滑抽屉，右侧 Changes/Agents 变为底部 `Sheet`，底部 Terminal 切换为全屏 Tab；
> - 顶部保留极简 `Next Blocked` 快捷胶囊，让用户在手机上可以 2 秒内完成审批、看 Diff、发 Steer 纠偏。

### 3.2 左栏：Inbox-First 指挥侧栏

融合 T3 Code 的收件箱流与 Herdr 的工作区聚合：

1. **Needs Attention / Inbox 区（顶部）**：
   - 仅展示 `blocked`、`working`、`done`（未 Settle）的活跃 Thread，按紧急度（`blocked` 置顶）与最近事件排序。
   - 每行仅保留 2 行高信息：第 1 行「状态点 + Thread 标题」；第 2 行「所属 Workspace · 简洁状态/变更摘要（如 `Approve · bash` 或 `+42 -12 · 2m`）」。
   - **按意图显隐次要操作**（对齐 `docs/DESIGN.md` 第 4 节）：悬停或键盘聚焦行时，右侧浮出 `Settle (✓)`、`Snooze`、`更多 (⋯)` 按钮，不产生布局位移。
2. **Workspaces 区（下方）**：
   - 按注册工作区折叠展示，工作区标题右侧显示冒泡状态点与活跃数（Herdr Roll-up）。
   - 支持 **`+ New Thread`** 快捷入口（带 `CascadeMenu` 选项：共享工作区 / 新建 Worktree / 启动 CLI Agent PTY / Scratch 临时线程）。
   - 支持 **拖拽调宽与彻底收起**：拖拽分隔条隐藏后，左侧边缘提供悬停呼出热区（T3 Code 交互）。
   - 支持 **文件拖放**：桌面端拖拽文件到侧栏任意 Thread 行直接附加为上下文/图片附件。
3. **底栏状态条**：
   - 简洁呈现连接状态、全局阻塞数提示与 `Settings` 入口；遵循极简规范，不放标语或说明文案。

### 3.3 中栏：Hybrid Thread 主舞台

中栏根据当前 Thread 的模式提供 **三种无缝切换的呈现形态**（通过顶栏 Segmented Control 或快捷键切换）：

1. **Chat 视图（Forge 原生模式）**：
   - 复用并升级现有 `Transcript` + `Composer`，补齐 Forge Core 已有但尚未展示的核心体验：
     - **Plan 吸顶条**：订阅 `plan_updated` 事件，展示当前步骤进度（折叠态单行，展开看清单）。
     - **Approval & Advisor 统一干预卡**：不仅处理 `approval_requested`，还渲染子代理发来的 `advisor_update` 问题卡片（含选项按钮与自定义回复框）。
     - **Steer（运行中插话）与 Input Queue（排队追问）**：当会话处于 `running` 时，输入框不再禁用！用户可直接发送：
       - `Enter`：**Steer**（调用 `steerRun` 在工具间隙立刻纠偏）或 **Enqueue**（调用 `enqueueInput` 排队等待当前轮结束）；提供明确模式切换与队列预览条（支持 `cancelInput` / `pauseInputs` / `resumeInputs`）。
       - `Cmd/Ctrl+Enter`（T3 Code 特性）：**后台提交并立即开启同配置新草稿 Thread**，适合连续批量派发任务。
     - **多模型 / 多引擎并行派发**：新建草稿时支持选择多个模型或同时拉起 `Forge + Claude Code`，系统自动为每个分支分配独立 Worktree 并并排跟踪。
2. **Terminal 视图（Herdr PTY 模式）**：
   - 使用 NSH 原生 `Terminal` 组件直连后台 PTY WebSocket；
   - 支持 **Herdr 风格分屏与缩放**（基于 NSH `DockArea` 的 `splitAt` 与 `toggleZoom`）：在单个 Thread 内可向右/向下分屏运行多个终端（例如左栏 Claude Code、右栏测试监听、下栏日志），并支持 tmux 风格快捷前缀或 `Cmd+D` / `Cmd+Shift+D` 分屏。
   - 终端标签栏展示每个 Pane 的 4 态小圆点与前台进程名。
3. **Split 混合视图（默认推荐用于开发任务）**：
   - 上半区为 Forge Chat 结构化流，下半区为可折叠的 `Terminal Dock`（自动 `cd` 到当前 Thread 的 Worktree 目录）；
   - 当用户需要手动跑命令或接管 CLI Agent 时，一键展开底部终端，无需离开当前上下文。

### 3.4 右栏：审阅与编排抽屉（Review & Fleet Drawer）

取代当前只读键值对的 `Inspector.tsx`，默认收起，通过顶栏 Diff 计数按钮（如 `+42 -12`）或快捷键 `Cmd+Shift+D` 展开，内含 4 个 Tab（基于 NSH `Tabs`）：

1. **Changes（T3 Code 审阅与交付流）**：
   - 顶部为当前 Worktree 分支名、领先/落后提交数、以及改动文件列表（整合 `git status/diff` 与 Forge `changes`）。
   - 下方使用 NSH 原生 **`DiffView`** 展示 Split 或 Unified 词级 Diff，支持按 Hunk 跳转（`goToHunk`）。
   - **Checkpoints 切换**：接入 Forge Core `listCheckpoints` / `getCheckpointDiff` / `restoreCheckpoint`，允许按时间线回看任意一步改动并一键回滚。
   - **底部交付操作栏（One-Click Delivery）**：
     - 普通 Thread：`Stage & Commit`（支持自动生成提交信息）、`Push`、`Create PR`（调用宿主机 `gh pr create`）；
     - Super-agent Thread：直接展示待审 `Outbox`（comment / label / push / pull_request）卡片，提供 `Approve & Send` / `Reject`。
2. **Files（工作区文件浏览）**：
   - 基于 NSH 原生 **`Tree`** + 只读 **`Editor`**，直连 Forge Core `listWorkspaceEntries` / `readWorkspaceFile`（对 PTY-only Thread 则走 Gateway `/api/git/files`）。
   - 支持点击文件一键将路径插入 Composer 作为上下文引用。
3. **Agents（Herdr 多 Agent 编排拓扑）**：
   - 树形展示当前 Thread 的 **Sub-agents**（来自 `agent_update` / `agent_progress` 与 `parentSessionId`）、**关联 PTY Panes**、**后台 `async_task`** 以及 **Super-agent WorkItems**；
   - 每个子节点显示其 4 态、模型/引擎、所在 Worktree 路径、当前正在执行的工具/命令，点击可直接切换聚焦或发送 `steer` / `cancel` / `answer`。
4. **Info（精简运行时诊断）**：
   - 保留现有 `Inspector` 的核心诊断信息（Connection、Client/Cursor、Worktree 路径、Context Window 进度条、Token & 估算费用 `getUsageStats`、MCP/Plugin 健康状态、Session 操作如 Rename / Fork / Compact / Export）。

### 3.5 全局命令面板与快捷键（Command Center）

基于 NSH 原生 `Command` 组件与 `keymap.bind`，提供桌面级全键盘操作：

| 快捷键 | 动作 | 来源特性 |
| --- | --- | --- |
| `Cmd/Ctrl + K` | 打开全局 Command Palette（搜索 Thread、切换 Workspace、执行动作） | T3 Code |
| `Cmd/Ctrl + J` | 跳转到下一个 `blocked` 线程/审批卡（跨工作区零遗漏巡检） | Herdr |
| `Cmd/Ctrl + N` | 新建 Thread（记住上次 Workspace 与隔离模式） | T3 Code |
| `Cmd/Ctrl + Enter` | 后台提交当前草稿并立即打开同配置新草稿 | T3 Code |
| `Cmd/Ctrl + \`` | 展开/收起当前 Thread 底部 Terminal Dock | 混合模式 |
| `Cmd/Ctrl + D` / `Cmd/Ctrl + Shift + D` | 当前终端向右分屏 / 向下分屏 | Herdr |
| `Cmd/Ctrl + Shift + Z` | 放大/还原当前焦点 Pane（Zoom） | Herdr |
| `Cmd/Ctrl + Shift + R` | 打开/关闭右侧 Changes & Review 抽屉 | T3 Code |

### 3.6 严格对齐 `docs/DESIGN.md` 视觉规范

为了避免融合两款工具后退化成「花哨的暗黑仪表盘」，界面实现强制遵循 [`docs/DESIGN.md`](./DESIGN.md)：

1. **90/10 色彩纪律**：底色、侧栏、审阅面板、代码区、终端容器全部使用中性灰阶；唯一强调色（`primary`）仅用于主 CTA、当前激活焦点与关键运行态。4 态辨识遵循「**文字 + 字重 + 极简圆点**」优先级，严禁把整行卡片涂成大面积红黄绿或使用霓虹渐变。
2. **严禁大框套小框**：侧栏列表项、工具步骤、Diff 区块、Terminal Dock 全部采用单层表面与 4px 栅格留白分组，不套多层边框卡片，删去非结构性分割线与解释性副标题。
3. **桌面多级菜单与按意图显隐**：Workspace 选择、新建 Thread 模式、模型/路由切换统一使用已落地的 `CascadeMenu`（开启延时 120ms + 关闭延时 220ms + 安全三角区）；复制、Settle、Snooze、关闭 Pane 等次要操作默认隐藏，hover/focus 时无位移显形。
4. **真机浏览器视觉验收**：每个阶段交付均须在亮/暗双模式、常规/紧凑双宽度下完成真实浏览器截图核对。

---

## 4. 系统架构与后端设计

### 4.1 总体进程与通信拓扑

将现有单文件网关 [`scripts/forge-nsh.mjs`](../scripts/forge-nsh.mjs) 重构为模块化的 **`server/` Control Plane**，在单进程内协同编排所有后端服务，同时保持 `vendor/forge-core` 零修改：

```mermaid
flowchart TD
  Client["浏览器 / NSH Desktop / Mobile\n(NSH WASM UI)"]
  subgraph Gateway["Forge NSH Control Plane (server/)"]
    HTTP["HTTP / WS 统一网关\n(鉴权 + CSP + 同源校验 + 静态托管)"]
    Fleet["Fleet State Hub\n(Workspace / Thread / 4态聚合 / 持久化)"]
    PtyMgr["PTY Daemon & Detector\n(本地 PTY / 可选 herdr-core 桥接)"]
    GitSvc["Git & Worktree Service\n(Worktree / Diff / Branch Lock / PR)"]
    CtlSock["Local Control Socket\n(forge-nsh ctl / Agent 编排原语)"]
  end
  Core["Forge Core 子进程\n(vendor/forge-core, 127.0.0.1:随机端口\n--multi-workspace --socket)"]
  LocalCLI["外部 CLI Agents / Shells\n(claude / codex / opencode / bash)"]
  HerdrOpt["可选: herdr-core (hc)\n(本地或远端 SSH 节点)"]

  Client <-->|"HTTP + WS (同源)"| HTTP
  HTTP -->|"/api/* & /api/events 代理"| Core
  HTTP -->|"/api/fleet/* & /api/fleet/events"| Fleet
  HTTP -->|"/api/pty/* & /api/pty/:id/ws"| PtyMgr
  HTTP -->|"/api/git/*"| GitSvc
  Fleet <-->|"内部订阅事件流"| Core
  Fleet <-->|"状态与生命周期事件"| PtyMgr
  Fleet <-->|"Worktree / 分支元数据"| GitSvc
  CtlSock <--> Fleet
  CtlSock <--> PtyMgr
  PtyMgr --> LocalCLI
  PtyMgr -.->|"可选适配"| HerdrOpt
```

### 4.2 模块一：Forge Core 能力全量接入（零改动 submodule）

1. **启动参数升级**：
   - `server/core-supervisor.mjs` 启动 `vendor/forge-core/dist/web/serve.js` 时：
     - 传入 `--multi-workspace`，解锁跨项目工作区切换；
     - 传入 `--socket <runDir>/forge-core.sock`，使终端里的 `forge attach` 与 Web UI 操作同一运行时；
     - 按配置透传 `--super-agent`。
2. **Fleet Hub 内部订阅**：
   - Gateway 内部以独立系统客户端连接 Forge Core 的 `/api/events`，将所有 `run_started`、`approval_requested`、`approval_resolved`、`advisor_update`、`agent_update`、`plan_updated`、`run_finished`、`superagent_*` 事件实时喂给 `Fleet State Hub`，驱动全局 4 态计算与浏览器通知。
3. **高价值待接入 RPC 清单**（全部已在 [`vendor/forge-core/src/shared/ipc.ts`](../vendor/forge-core/src/shared/ipc.ts) 中实现）：

| 能力域 | 已有 RPC 方法 | 前端落点 |
| --- | --- | --- |
| **会话管理** | `renameSession`、`archiveSession`、`forkSession`、`compactSession`、`getSessionPage`、`exportSession` | 侧栏右键/悬停菜单、长会话分页加载、上下文压缩 |
| **运行干预** | `steerRun`、`enqueueInput`、`listInputs`、`cancelInput`、`pauseInputs`、`resumeInputs` | Composer 运行中插话、持久排队条、队列暂停/恢复 |
| **工作区与文件** | `POST /api/workspaces/browse`、`listWorkspaceEntries`、`readWorkspaceFile`、`getProjectContext` | 多工作区选择器、右侧 `Files` 文件树与只读预览 |
| **检查点与回滚** | `listCheckpoints`、`getCheckpointDiff`、`restoreCheckpoint` | 右侧 `Changes` 抽屉检查点时间线与单步回滚 |
| **宿主与用量** | `getHostState`、`getUsageStats`、`getDiagnostics` | 全局活动运行恢复、右侧 `Info` 用量与上下文预算 |
| **Super-agent** | `getSuperAgentState`、`listWorkItems`、`stopWorkItem`、`resumeWorkItem`、`listSuggestions`、`decideSuggestion`、`listOutbox`、`decideOutbox` | Inbox 统一审批项、右侧 `Agents` & `Changes` Outbox 审批 |
| **生态扩展** | `listMcpServers`、`registerMcpServer`、`setMcpEnabled`、`getMcpHealth`、`listPlugins`、`configurePlugin` | 设置页新增 MCP 与 Plugins 分区 |

### 4.3 模块二：PTY Daemon 与 Herdr 风格状态探测（`server/pty/`）

这是实现「Herdr WebUI 版」的关键增量模块：

1. **双后端抽象（`PtyBackend` 接口）**：
   - **Built-in Local PTY Backend（默认）**：基于 `node-pty`（或无原生编译依赖时的轻量 Rust/Python PTY helper 回退）在宿主机直接管理伪终端进程树。
   - **Herdr Bridge Backend（可选增强）**：启动时检测宿主机是否存在 `hc` / `herdr`，若启用桥接，则直接复用 `herdr-core` 的守护进程、屏幕清单与远端 SSH 节点管理，将 Herdr 已有的 Workspace / Pane 零拷贝映射到本工作台。
2. **断线持久化与 RingBuffer 回放**：
   - 每个 Pane 维护独立循环缓冲区（默认 `256 KiB` 原始 ANSI 字节流 + 末屏快照元数据）。
   - 浏览器打开或重连 `/api/pty/:paneId/ws` 时，先收到一次 `snapshot` 帧恢复屏幕与回滚历史，随后切入低延迟流式二进制/UTF-8 帧；窗口变化通过控制帧 `{ type: "resize", cols, rows }` 实时通知 PTY。
   - 多客户端同时打开同一 Pane 时，采用「最后活跃客户端主导尺寸 / 最小公共尺寸策略」，防止手机端打开把桌面终端压扁。
3. **Agent-Native 4 态探测器（Screen & Process Detector）**：
   - 不强求每个外部 CLI 都写钩子，采用三层信号融合判定状态：
     1. **进程树探测**：轮询/事件检测 PTY 前台进程组（`tcgetpgrp` / `/proc`），区分裸 Shell（`bash`/`zsh`/`fish`）与活跃 Agent/命令（`claude`、`codex`、`opencode`、`vitest`、`cargo` 等）；
     2. **输出活性窗口**：监控字节输出速率与静默时长（如输出持续活跃 → `working`）；
     3. **阻塞/完成特征匹配**：对剥离 ANSI 转义后的末 20 行屏幕文本运行规则集（可配置 Profile，内置 Claude Code / Codex / OpenCode / 通用 `[y/N]` 确认提示、OSC 9/777 桌面通知转义序列、以及进程退出码），精准识别 `blocked` 与 `done`。

### 4.4 模块三：Git & Worktree 编排服务（`server/git/`）

这是实现「T3 Code 隔离与交付流」的关键增量模块：

1. **Worktree 生命周期管理**：
   - 隔离目录统一落在 `<stateDir>/worktrees/<repo-hash>/<thread-short-id>`（避免污染用户仓库同级目录）。
   - 创建 Thread 选择 `Isolated Worktree` 时，执行 `git worktree add -b forge/<slug>-<shortId> <targetDir> <baseRef>`，并记录 `baseRevision` 与关联 `threadId`。
   - **Branch Collision Guardrail（防冲突锁）**：记录每个 checkout 路径上当前正在 `working` 的 Thread；如果另一条共享同一 checkout 的 Thread 试图切换分支或执行破坏性操作，服务层直接拒绝并返回冲突提示，引导用户新建 Worktree。
2. **实时 Diff 与一键交付**：
   - `GET /api/git/status?threadId=...`：返回当前分支、ahead/behind、staged/unstaged/untracked 列表。
   - `GET /api/git/diff?threadId=...&mode=working|branch`：返回结构化 Diff（文件级 + Hunk 级，直接适配 NSH `DiffView`），支持对比 `HEAD` 或对比 `baseRevision`（整条 Thread 的累计变更）。
   - `POST /api/git/commit`、`POST /api/git/push`、`POST /api/git/pr`：
     - 严格限制仅允许在已注册 Workspace / Worktree 目录内执行；
     - 涉及远端写操作（Push / PR）前在 UI 层展示明确摘要确认；PR 创建复用宿主机已登录的 `gh` CLI。

### 4.5 模块四：Fleet State Hub、通信协议与本地编排原语

1. **状态持久化（`.forge-nsh/state/`）**：
   - 采用轻量原子存储（SQLite via Node 22 内置 `node:sqlite` 或原子写 JSON + JSONL 事件日志），保存：
     - `workspaces`（已注册项目、最近打开时间、默认隔离策略）；
     - `threads`（`id`、`workspaceId`、`kind: forge|pty|hybrid`、`forgeSessionId`、`paneIds[]`、`worktree`、`branch`、`lastSettledAt`、`snoozedUntil`、`pinned`）；
     - `layouts`（每个 Workspace / Thread 的 `DockArea` 布局快照，跨刷新与跨桌面端同步）。
2. **统一 HTTP & WebSocket 接口面**：

| 路径 | 协议 | 职责 |
| --- | --- | --- |
| `/api/connect`, `/api/rpc`, `/api/events`, `/api/workspaces/browse` | HTTP / WS | 透明代理至 Forge Core（保持与现有协议 100% 兼容） |
| `GET /api/fleet/bootstrap` | HTTP | 一次性返回全量 `workspaces`、`threads`（含聚合 4 态）、`panes`、`inboxCounts` 与当前 `fleetCursor` |
| `POST /api/fleet/workspaces` / `DELETE ...` | HTTP | 注册、移除工作区 |
| `POST /api/fleet/threads` / `PATCH ...` | HTTP | 创建 Thread（含自动建 Worktree / Forge Session / PTY）、Settle、Snooze、Pin、重命名、清理 Worktree |
| `WS /api/fleet/events?cursor=...` | WS | 增量推送状态变更（`thread_updated`、`workspace_rollup`、`pane_state_changed`、`git_dirty`、`attention_alert`），带 cursor 重放 |
| `POST /api/pty/panes` / `DELETE /api/pty/panes/:id` | HTTP | 创建、销毁、向 Pane 发送文本（`send`）、读取快照文本（`read`） |
| `WS /api/pty/panes/:id/ws` | WS | 实时 PTY 双向流（`snapshot` / `data` / `resize` / `exit`） |
| `/api/git/*` | HTTP | Worktree 管理、Git status/diff、Commit / Push / PR |

3. **Herdr 风格 Agent-to-Agent 本地编排原语（`forge-nsh ctl`）**：
   - Control Plane 同时监听私有目录内的 Unix Domain Socket（`<runDir>/control.sock`，权限 `0600`），并提供轻量 CLI `forge-nsh ctl`（亦可注册为 Forge Core 的本地 MCP Server）：
     - `forge-nsh ctl thread list --json`
     - `forge-nsh ctl pane spawn --thread <id> --cmd "<cmd>"`
     - `forge-nsh ctl pane send <paneId> "<input>"`
     - `forge-nsh ctl pane read <paneId> --lines 100`
     - `forge-nsh ctl pane wait <paneId> --until done,blocked --timeout 300s`
   - 这样，无论是 Forge Core 的 Agent 还是终端里的 Claude Code / Codex，都可以像在 Herdr 中一样编程式地拉起子任务、跑测试、读日志、等待结果，而人类在 Web UI 的 `Agents` 抽屉与 `Inbox` 中全程可见、随时可接管。

### 4.6 安全边界演进方案

引入 PTY（等价于宿主机 Shell 执行权）与 Git Push 后，安全模型必须从当前的「无鉴权局域网裸连」分阶段升级：

| 访问场景 | 安全机制 |
| --- | --- |
| **本机回环（`127.0.0.1`）** | 默认免登录，严格校验 `Host` + `Origin` + 同源 CSP + `Sec-Fetch-Site` |
| **局域网（LAN IPv4）** | **必须启用配对令牌（Pairing Token）**：启动时在终端打印一次性配对码/二维码 URL，浏览器兑换 `HttpOnly; SameSite=Strict` 会话 Cookie；未配对客户端禁止访问 `/api/pty/*`、`/api/git/*` 与 `/api/rpc` |
| **跨网远程（手机/外出）** | 不直接裸露公网端口；推荐通过 Tailscale / WireGuard / Cloudflare Tunnel / 反向代理 TLS 访问，Control Plane 支持 `--trust-proxy-tls` 与令牌吊销 |
| **路径与进程隔离** | 所有 Git/文件接口强制 `realpath` 校验在已注册 Workspace 或托管 Worktree 内；Super-agent Worker 沿用 Forge Core 既有的 `GH_CONFIG_DIR` 凭据隔离 |

---

## 5. 前端工程架构（基于 NSH 0.7.1）

### 5.1 NSH 0.7.1 原生能力映射

盘点 `.nsh/types/nsh/base.d.ts` 后，几乎所有核心重型交互均有原生组件支撑，避免在 WASM 中重造轮子：

| 功能模块 | NSH 原生组件 / API | 工程备注 |
| --- | --- | --- |
| 三栏主框架 + 终端多窗格分屏 | `DockArea` + `ResizablePanelGroup` | 支持拖拽调宽、分屏 `splitAt`、缩放 `toggleZoom`、宽窄自动切换抽屉/Sheet |
| 持久化交互终端 | `Terminal` (`write`/`reset`/`onData`/`onResize`) | 直接对接 `/api/pty/panes/:id/ws`，启用 Geist Mono 与主题色令牌 |
| 实时代码 Diff 审阅 | `DiffView` (`split`/`unified`/`goToHunk`/`revertHunk`) | 取代手写简化 Diff，提供词级高亮与 Hunk 导航 |
| 工作区文件浏览器 | `Tree` + 只读 `Editor` | 复用 `listWorkspaceEntries` / `readWorkspaceFile` |
| 全局命令面板 | `Command` + `keymap.bind` | 实现 `Cmd+K` 与全套键盘导航 |
| 审阅抽屉分区与设置 | `Tabs`、`Sheet`、`Dialog`、`ToastStack` | 保持单层表面，去嵌套卡片 |
| 桌面多级菜单 | 已有 `src/ui/menu.tsx` (`CascadeMenu`) | 保留已实现的开启/关闭延时与安全三角区 |
| 跨端状态通知 | `Notifications`（支持时）+ 浏览器标题未读计数 | `blocked` 发生时立即提醒 |

### 5.2 前端模块拆分规划

当前 [`src/store.ts`](../src/store.ts) 已达 866 行，随着 Fleet、PTY、Git Review 加入，拆分为职责清晰的领域 Store 与组件目录：

```text
server/                          # Control Plane 后端（替代单文件 scripts/forge-nsh.mjs）
├── index.mjs                    # 启动入口、CLI 参数、优雅关闭
├── gateway.mjs                  # HTTP/WS 路由、鉴权、CSP、Forge Core 反向代理
├── core-supervisor.mjs          # Forge Core 子进程生命周期 + 内部事件订阅
├── fleet-hub.mjs                # Workspace/Thread/4态聚合与状态持久化
├── pty/
│   ├── manager.mjs              # PTY 会话池、RingBuffer、多端尺寸协商
│   ├── detector.mjs             # Agent 4态探测器（进程树 + 屏幕规则）
│   └── herdr-bridge.mjs         # 可选 herdr-core (hc) 适配器
├── git/
│   ├── worktree.mjs             # Worktree 创建/清理 + Branch Collision Lock
│   └── delivery.mjs             # status / diff / commit / push / gh pr
└── control-socket.mjs           # 本地 Unix socket（forge-nsh ctl）

src/                             # NSH 0.7.1 前端
├── protocol/
│   ├── forge.ts                 # Forge Core RPC/WS 客户端（扩展至全量 RPC）
│   ├── fleet.ts                 # Fleet / Git / PTY API 与 WS 客户端
│   └── types.ts                 # 共享类型定义
├── stores/
│   ├── connection.ts            # 连接、鉴权、双 WS 断线重连
│   ├── fleet.ts                 # Workspaces、Threads、Inbox 排序与 Roll-up
│   ├── session.ts               # Forge 会话快照、流式 delta、Steer & Input Queue
│   ├── pty.ts                   # PTY Pane 状态、连接管理、输出缓冲句柄
│   ├── review.ts                # Git Diff、Checkpoints、文件树、Commit/PR 状态
│   └── layout.ts                # DockArea 布局、抽屉开关、快捷键状态
├── components/
│   ├── inbox/                   # 左侧 Inbox + Workspace 分组侧栏
│   ├── stage/                   # 中栏顶栏、Forge Chat、Steer/Queue Composer
│   ├── terminal/                # NSH Terminal 封装、多窗格 Dock、Pane 工具条
│   ├── review/                  # 右侧 4-Tab 抽屉（Changes / Files / Agents / Info）
│   ├── command/                 # Cmd+K 命令面板、新建 Thread 弹窗
│   └── settings/                # Provider / General / MCP / Plugins / Super-agent
└── ui/                          # 遵循 docs/DESIGN.md 的基础原语（Button/Badge/CascadeMenu/...）
```

### 5.3 性能与流畅度护栏（T3 Code 标准）

- **流式高频事件合并**：`text_delta`、`reasoning_delta` 与 PTY `data` 帧按每帧（`requestAnimationFrame` / 16ms）合并写入信号或直接命令式调用 `terminalRef.write(chunk)`，避免 PTY 高频刷屏触发组件树重渲染。
- **后台 Pane 零渲染开销**：未显示的 Thread/Pane 保持后台状态订阅（仅接收 4 态变化事件），不挂载 DOM/Canvas 终端流；切回时从 `snapshot` 瞬时恢复。
- **长会话分页**：超过阈值消息的 Forge Session 改用 `getSessionPage` 按需加载历史，避免一次性全量渲染卡顿。

---

## 6. 分阶段实施路线图（Phased Roadmap）

采用「**先释放现有能力打造 T3 Code 壳层 → 再补 Git Worktree 隔离 → 再落 Herdr PTY 底座 → 最后打通多 Agent 编排与远端节点**」的渐进式路线，确保每个阶段都是可独立运行、可验收的完整版本。

```mermaid
flowchart LR
  P1["Phase 1\nT3 Code 壳层 +\nForge Core 能力释放"] --> P2["Phase 2\nGit Worktree 隔离 +\n一键 Diff/PR 交付"]
  P2 --> P3["Phase 3\nHerdr PTY Daemon +\n4态探测 + 配对鉴权"]
  P3 --> P4["Phase 4\nAgent 编排闭环 +\nHerdr Bridge / 远端节点"]
```

### Phase 1：T3 Code 工作台形态 + Forge Core 能力全量释放（无新原生依赖）

- **目标**：不引入 PTY，先把界面重构为 T3 Code 的收件箱式三栏工作台，并接通 `vendor/forge-core` 已具备的高阶能力。
- **核心交付**：
  1. 启动 Forge Core 启用 `--multi-workspace`，接入 `/api/workspaces/browse`，支持多项目工作区注册与切换；
  2. 重构左栏为 **Attention Inbox + Workspaces 分组**，接入 `Settle` / `Snooze`、会话重命名/归档/Fork/Compact、4 态冒泡；
  3. 升级 Composer：接入 `steerRun`（运行中插话）、`enqueueInput`/`listInputs`/`cancelInput`/`pauseInputs`/`resumeInputs`（持久追问队列）、`Cmd+Enter` 后台提交；
  4. 升级右侧为 4-Tab Review 抽屉：接入 NSH `DiffView` + Forge Checkpoints 回滚、NSH `Tree` + `Editor` 文件浏览、`Agents`（Sub-agent 与 Advisor 问答）、`Info`（`getUsageStats` 用量统计）；
  5. 接入 NSH `Command` 命令面板（`Cmd+K`、`Cmd+J` 跳下一个 `blocked`）与 `ResizablePanelGroup` 可调宽布局；
  6. 彻底对齐 [`docs/DESIGN.md`](./DESIGN.md)（90/10 配色、去嵌套、放大留白、按意图显隐）。
- **验收标准**：多工作区下同时跑 3 个 Forge 会话，能在 Inbox 一键跳转审批/答疑、运行中插话纠偏、在 `DiffView` 审阅并回滚 Checkpoint；亮/暗与桌面/紧凑真实浏览器截图全部过审。

### Phase 2：Git Worktree 隔离与一键交付流

- **目标**：补齐 T3 Code 最具代表性的并行开发安全网与交付闭环。
- **核心交付**：
  1. 将 `scripts/forge-nsh.mjs` 拆分为 `server/` 模块化结构，新增 `server/fleet-hub.mjs` 与 `server/git/`；
  2. 新建 Thread 支持 3 种模式：**共享工作区 / 新建隔离 Worktree（自动建分支）/ Scratch 临时目录**，并实现 Branch Collision Guardrail；
  3. 支持同一提示词多模型并行发起（自动分派多个隔离 Worktree）；
  4. 右侧 `Changes` 升级为真实 Git Diff（工作区变动 + 相对 `baseRevision` 累计变动），支持 `Stage / Commit / Push / Create PR`；
  5. 接入 Super-agent WorkItems、Suggestions 与 Outbox 审批到统一 Inbox 与 `Changes` 交付栏。
- **验收标准**：同一 Git 仓库可并行开启 2 条隔离 Worktree 线程互不踩文件，审阅 Diff 后在 UI 内一键提交并推送分支/创建 PR；共享 checkout 运行时尝试切换分支被准确拦截。

### Phase 3：Herdr PTY Daemon、混合终端舞台与安全升级

- **目标**：补齐 Herdr 的核心灵魂——后台持久化 PTY、任意外部 CLI Agent 托管、4 态自动探测与多窗格终端。
- **核心交付**：
  1. 实现 `server/pty/`（内置本地 PTY Runtime + `256 KiB` RingBuffer 回放 + 多客户端尺寸协商）；
  2. 实现 Agent 4 态探测器（内置 Claude Code、Codex、OpenCode、Forge CLI 与通用 Shell 规则），将 PTY 状态无缝汇入全局 Inbox 与 Workspace Roll-up；
  3. 前端接入 NSH 原生 `Terminal` + `DockArea`，支持：
     - 纯 `pty` Thread（全屏/分屏多终端，支持向右/向下分屏与 Zoom）；
     - `hybrid` Thread（Forge Chat + 底部可折叠 Worktree Terminal Dock）；
  4. **安全升级**：局域网监听默认启用一次性配对码 + `HttpOnly` 会话 Cookie 认证，保护 PTY 与 Git 写接口。
- **验收标准**：在浏览器中开启 Claude Code / Shell 终端并分屏，刷新或关闭浏览器 1 分钟后重连，终端历史与运行进程完整保留；CLI Agent 等待确认时，Inbox 自动亮起 `blocked` 提醒并可通过 `Cmd+J` 瞬移接管。

### Phase 4：Agent-to-Agent 编排闭环与远端 / Herdr Bridge 扩展

- **目标**：实现 Agent 编排 Agent 的完整闭环，并向多机远端环境扩展。
- **核心交付**：
  1. 落地本地 Unix Socket 与 `forge-nsh ctl`（含内置 MCP Server 暴露），支持 Agent 编程式 `spawn` / `send` / `read` / `wait` 其他 Thread 或 Pane；
  2. 可选 `herdr-core` (`hc`) 后端适配器：宿主机已装 Herdr 时直接复用其本地/SSH 远端守护进程，单工作台纳管本地与远端服务器上的所有 Agent；
  3. 移动端巡检与审批打磨（底部手势 Sheet、快捷审批条、弱网重连优化）；
  4. 设置页补齐 MCP Server 管理、Plugins 配置与 Super-agent 可视化配置。
- **验收标准**：主 Agent 可通过工具自动拉起独立测试 Pane 并等待其完成再继续修复，全过程在 `Agents` 拓扑视图中实时可见；可选接入远端 SSH 节点并统一状态冒泡。

---

## 7. 已确定的产品与技术决策（ADRs）

以下关键架构决策已拍板并作为各阶段实现基准：

1. **ADR-1 — PTY 后端策略（Phase 3）**：采用 **内置轻量本地 PTY Runtime + 可选 `herdr-core` (`hc`) 桥接适配器**。保证 `forge-nsh` 默认零外部前置依赖开箱即用；若宿主机已安装 `herdr-core`，自动探测并解锁远端 SSH 节点与原生 Herdr 守护进程桥接。
2. **ADR-2 — 默认 Thread 形态**：新建项目 Thread 默认采用 **`hybrid`（Forge Chat 主舞台 + 按需拉起底部 Worktree Terminal Dock）**，同时在新建菜单中并列提供 `CLI Agent (PTY)` 与 `Scratch` 入口。
3. **ADR-3 — 局域网安全鉴权（Phase 3）**：本机回环免登录；局域网监听采用 **一次性配对码/配对链接兑换 `HttpOnly; SameSite=Strict` 会话 Cookie**，支持多设备独立配对与一键吊销。
4. **ADR-4 — 视觉色彩纪律（对齐 [`docs/DESIGN.md`](./DESIGN.md)）**：严守 90% 中性灰阶 + ≤10% 强调色；仅在 6px 状态圆点与 Diff 增删行淡底保留极小面积语义色以保障 `blocked`/`working` 与代码审阅辨识度，所有容器、按钮与表面保持中性极简与单层结构。
5. **ADR-5 — 落地起点**：优先执行 **Phase 1**（启用 `--multi-workspace`、Attention Inbox + Workspace 4 态冒泡侧栏、Steer + Input Queue、4-Tab Review 抽屉含原生 `DiffView`/Checkpoints/`Tree`/`Editor`/Sub-agents/Usage、`Cmd+K` 命令面板与可拖拽三栏布局），随后按路线图顺序推进 Phase 2–4。
