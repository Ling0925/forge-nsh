export type PermissionKey = "readonly" | "workspace" | "unrestricted";
export type ThemeKey = "system" | "light" | "dark";
export type ReasoningKey = "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type AttentionKey = "blocked" | "working" | "done" | "idle";

export const STATUS_LABELS_ZH: Readonly<Record<string, string>> = {
  running: "运行中",
  awaiting_approval: "待审批",
  completed: "已完成",
  cancelled: "已取消",
  failed: "执行失败",
  interrupted: "已中断",
  idle: "空闲",
};

export function statusLabelZh(status: string | undefined): string {
  if (!status) return STATUS_LABELS_ZH.idle!;
  return STATUS_LABELS_ZH[status] ?? STATUS_LABELS_ZH.idle!;
}

export const ATTENTION_LABELS_ZH: Readonly<Record<AttentionKey, string>> = {
  blocked: "等待确认",
  working: "执行中",
  done: "待查看",
  idle: "空闲",
};

export function attentionLabelZh(state: AttentionKey): string {
  return ATTENTION_LABELS_ZH[state];
}

export const CONNECTION_LABELS_ZH: Readonly<Record<string, string>> = {
  live: "在线",
  online: "在线",
  connecting: "连接中",
  offline: "离线",
};

export function connectionLabelZh(state: string | undefined): string {
  if (!state) return CONNECTION_LABELS_ZH.offline!;
  return CONNECTION_LABELS_ZH[state] ?? CONNECTION_LABELS_ZH.offline!;
}

export const WORK_ITEM_STATUS_LABELS_ZH: Readonly<Record<string, string>> = {
  queued: "排队中",
  running: "运行中",
  blocked: "等待确认",
  completed: "已完成",
  failed: "执行失败",
  stopped: "已停止",
};

export function workItemStatusLabelZh(status: string | undefined): string {
  if (!status) return "未知";
  return WORK_ITEM_STATUS_LABELS_ZH[status] ?? status;
}

export const DISPATCH_ACTION_LABELS_ZH: Readonly<Record<string, string>> = {
  created: "新建会话",
  continued: "继续会话",
  steered: "即时插话",
  queued: "已入队",
  spawned: "CLI 终端",
};

export function dispatchActionLabelZh(action: string | undefined): string {
  if (!action) return "已分发";
  return DISPATCH_ACTION_LABELS_ZH[action] ?? action;
}

export const NOTICE_KIND_LABELS_ZH: Readonly<Record<string, string>> = {
  approval_requested: "待审批",
  completed: "已完成",
  failed: "执行失败",
  cancelled: "已取消",
  interrupted: "已中断",
  dispatched: "已分发",
};

export function noticeKindLabelZh(kind: string | undefined): string {
  if (!kind) return "已分发";
  return NOTICE_KIND_LABELS_ZH[kind] ?? "已分发";
}

export const FILE_CHANGE_KIND_LABELS_ZH: Readonly<Record<string, string>> = {
  created: "新增",
  modified: "修改",
  deleted: "删除",
};

export function fileChangeKindLabelZh(kind: string | undefined): string {
  if (!kind) return "修改";
  return FILE_CHANGE_KIND_LABELS_ZH[kind] ?? kind;
}

export const PERMISSION_LABELS_ZH: Readonly<Record<PermissionKey, string>> = {
  readonly: "只读",
  workspace: "询问",
  unrestricted: "自动",
};

export function permissionLabelZh(permission: string | undefined): string {
  if (!permission) return PERMISSION_LABELS_ZH.workspace;
  return (PERMISSION_LABELS_ZH as Readonly<Record<string, string>>)[permission] ?? PERMISSION_LABELS_ZH.workspace;
}

export const PERMISSION_OPTIONS_ZH: readonly {
  readonly value: PermissionKey;
  readonly title: string;
  readonly subtitle: string;
}[] = [
  { value: "readonly", title: "只读", subtitle: "仅安全查看代码" },
  { value: "workspace", title: "询问", subtitle: "执行命令前需确认" },
  { value: "unrestricted", title: "自动", subtitle: "全自动自主执行" },
];

export const THEME_OPTIONS_ZH: readonly {
  readonly value: ThemeKey;
  readonly label: string;
}[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

export const REASONING_OPTIONS_ZH: readonly {
  readonly value: ReasoningKey;
  readonly title: string;
}[] = [
  { value: "default", title: "模型默认" },
  { value: "none", title: "关闭" },
  { value: "minimal", title: "极简" },
  { value: "low", title: "低" },
  { value: "medium", title: "中" },
  { value: "high", title: "高" },
  { value: "xhigh", title: "超高" },
  { value: "max", title: "最大" },
];

export const TOOL_TITLE_MAP_ZH: Readonly<Record<string, string>> = {
  read_file: "读取文件",
  list_files: "列出目录",
  list_directory: "列出目录",
  search_files: "搜索文件",
  grep: "搜索文件",
  glob: "搜索文件",
  find_files: "搜索文件",
  lsp: "代码语义",
  git_status: "Git 状态",
  git_diff: "Git 差异",
  git_log: "Git 提交记录",
  get_memory: "检索记忆",
  search_memory: "检索记忆",
  edit_file: "编辑文件",
  patch_file: "编辑文件",
  apply_patch: "编辑文件",
  write_file: "写入文件",
  append_file: "追加写入",
  delete_file: "删除文件",
  run_command: "执行命令",
  command_task: "命令任务",
  read_command_output: "读取命令输出",
  web_search: "联网搜索",
  web_fetch: "抓取网页",
  fetch_url: "抓取网页",
  spawn_agent: "子代理",
  async_task: "子代理",
  bot_dispatch: "调度分发",
  bot_list_projects: "列出项目",
  bot_list_sessions: "列出会话",
  bot_read_session: "查看会话",
  bot_answer_approval: "处理审批",
  bot_cancel_session: "停止会话",
  bot_archive_session: "归档会话",
  update_plan: "更新计划",
};

export function describeToolTitleZh(name: string): string {
  const direct = TOOL_TITLE_MAP_ZH[name];
  if (direct) return direct;
  if (name.startsWith("browser_")) return "浏览器操作";
  if (name.startsWith("mcp__")) {
    const parts = name.slice(5).split("__").filter(Boolean);
    return parts.length ? `MCP / ${parts.join(" / ")}` : "MCP 工具";
  }
  const normalized = name.replace(/_/g, " ").trim();
  return normalized || "工具";
}

export function buildAccessibleName(visibleLabel: string, detail?: string): string {
  const cleanLabel = visibleLabel.trim();
  const cleanDetail = detail?.trim() ?? "";
  if (!cleanLabel) return cleanDetail;
  if (!cleanDetail || cleanDetail === cleanLabel) return cleanLabel;
  if (cleanDetail.startsWith(cleanLabel)) return cleanDetail;
  return `${cleanLabel}，${cleanDetail}`;
}

export const ARIA_LABELS = {
  settingsNav: "设置导航",
  settingsSections: "设置分区",
  backToWorkbench: "返回工作台",
  refreshSettings: "刷新设置",
  defaultPermissionGroup: "默认执行权限",
  commandPalette: "命令面板",
  newThreadDialog: "新建线程",
  remoteHerdrCommand: "远程 Herdr 命令",
  newBranchName: "新分支名称",
  initialPrompt: "初始任务描述",
  newProjectDialog: "新建项目",
  editProjectDialog: "编辑项目",
  projectName: "项目名称",
  projectId: "项目标识",
  projectDescription: "项目简介",
  primaryWorkspace: "主工作区路径",
  addFolder: "添加附加目录路径",
  selectPlaceholder: "请选择…",
  selectSearchPlaceholder: "搜索选项…",
  selectEmpty: "无匹配选项",
  otpCodeInput: "6 位验证码",
  submenu: "子菜单",
  reviewTabs: "审阅标签页",
  closeInspector: "关闭审阅抽屉",
  quickOpenFile: "快速打开文件",
  refreshFiles: "刷新工作区文件",
  refreshHerdr: "刷新 Herdr 终端",
  prevHunk: "上一处差异块",
  nextHunk: "下一处差异块",
  discardFileChanges: buildAccessibleName("丢弃变更", "所选文件的工作区变更"),
  terminalInput: "终端命令输入",
  terminalSend: "发送到终端",
  terminalTapToType: buildAccessibleName("聚焦输入", "在终端中输入"),
  terminalFit: "使终端宽度适配当前屏幕",
  terminalCopyTail: "复制最近终端输出",
  copyCommand: "复制命令",
  copyStdout: "复制标准输出",
  copyStderr: "复制标准错误",
  toggleManagedSessions: "展开或收起托管会话",
  chooseCatalogModel: "选择模型目录中的模型",
  providerPreset: "预设服务商",
  providerRegion: "服务区域",
  providerName: "来源名称",
  providerProtocol: "接口协议",
  providerBaseUrl: "API 基础地址",
  providerModelId: "模型 ID",
  providerApiKey: "API 密钥",
  composerFocus: "聚焦消息输入框",
  transcriptSearch: "搜索当前对话内容",
  transcriptSearchPrev: "上一处匹配",
  transcriptSearchNext: "下一处匹配",
  transcriptSearchClose: "关闭对话搜索",
  triageBoard: "统一待处理看板",
  sidebarFilterInput: "筛选线程",
  sidebarFilterAll: "显示全部线程",
  sidebarFilterPending: "仅显示待处理线程",
  sidebarFilterDraft: "仅显示有草稿线程",
  quickSettleThread: "快速标记已处理",
  citeDiffSelection: "引用选中差异行到输入框",
  citeFileSelection: "引用选中代码行到输入框",
  openInFilesTab: "在文件树中打开此文件",
  inFileSearch: "在当前文件中搜索",
  inFileSearchPrev: "上一个文件匹配项",
  inFileSearchNext: "下一个文件匹配项",
  terminalSendToChat: buildAccessibleName("发到对话", "发送终端最近输出"),
  terminalAskFixError: "让代理排查终端错误",
  codeBlockQuote: "引用代码块到输入框",
  codeBlockRun: "在分屏终端中运行此命令",
  quoteSelection: "引用选中回复内容",
  editAndResend: "编辑并重新发送",
  reproCommandInTerminal: buildAccessibleName("在终端复现", "运行该命令"),
  approveOnceShortcut: "允许本次 (⌘⇧Y)",
  rejectShortcut: "拒绝执行 (⌘⇧N)",
  reconnectNow: "立即重连",
  compactContextNow: "立即压缩上下文",
  configureProviderNow: "先配置模型来源",
  renameActiveThread: "重命名当前线程",
} as const;

export function ariaOpenSettingsSection(title: string, dirty = false): string {
  const base = title.endsWith("设置") ? `打开${title}` : `打开${title}设置`;
  return dirty ? `${base}（有未保存修改）` : base;
}

export function ariaPermissionOption(title: string): string {
  return `${title}权限`;
}

export function ariaSearchSelect(label: string): string {
  return `搜索${label}`;
}

export function ariaRemoveFolder(folder: string): string {
  return `移除目录 ${folder}`;
}

export function ariaToggleModel(model: string): string {
  return `切换模型 ${model}`;
}

export function ariaRemoveWorktree(target: string): string {
  return `移除工作树 ${target}`;
}

export function ariaToggleStagePath(path: string): string {
  return `切换提交选择：${path}`;
}

export function ariaInspectDiff(path: string): string {
  return `查看差异：${path}`;
}

export function ariaInspectCommit(shortHash: string, subject: string): string {
  return `查看提交 ${shortHash}：${subject}`;
}

export function ariaViewCheckpoint(path: string): string {
  return `查看检查点：${path}`;
}

export function ariaOpenParentThread(title: string): string {
  return `打开父线程 ${title}`;
}

export function ariaOpenSubAgent(visibleLabel: string): string {
  return buildAccessibleName(visibleLabel, "打开子代理");
}

export function ariaKillPane(title: string): string {
  return `结束终端 ${title}`;
}

export function ariaOpenDiffFor(path: string): string {
  return `打开 ${path} 的差异`;
}

export function ariaCopyToolInput(name: string): string {
  return `复制 ${name} 输入参数`;
}

export function ariaCopyToolOutput(name: string): string {
  return `复制 ${name} 输出结果`;
}

export function ariaEditProviderSource(label: string): string {
  return `编辑模型来源 ${label}`;
}

export function ariaEditProfile(name: string): string {
  return `编辑角色 ${name}`;
}

export function ariaOpenManagedTarget(title: string): string {
  return `打开 ${title}`;
}

export function ariaCiteLines(path: string, startLine?: number, endLine?: number, visibleLabel?: string): string {
  const detail =
    typeof startLine === "number" && startLine > 0
      ? `引用 ${path}:${typeof endLine === "number" && endLine > startLine ? `L${startLine}-L${endLine}` : `L${startLine}`} 到输入框`
      : `引用 ${path} 到输入框`;
  return visibleLabel ? buildAccessibleName(visibleLabel, detail) : detail;
}

export function ariaOpenFileAtLine(path: string, line?: number, visibleLabel?: string): string {
  const defaultName =
    typeof line === "number" && line > 0 ? `在文件预览中打开 ${path} 第 ${line} 行` : `在文件预览中打开 ${path}`;
  if (!visibleLabel) return defaultName;
  const target = typeof line === "number" && line > 0 ? `${path} 第 ${line} 行` : path;
  const detail = visibleLabel.includes(path) ? "在文件预览中打开" : target;
  return buildAccessibleName(visibleLabel, detail);
}

export function ariaQuickSettleThread(title: string): string {
  return `标记线程「${title}」已处理`;
}

export function ariaConflictJump(title: string): string {
  return `跳转到冲突会话「${title}」`;
}

export function ariaImageAttachmentPreview(name?: string): string {
  const trimmed = name?.trim();
  return trimmed ? `图片附件预览：${trimmed}` : "图片附件预览";
}

export function fileStageBadgeZh(flags: {
  readonly staged?: boolean;
  readonly unstaged?: boolean;
  readonly untracked?: boolean;
}): "已暂存" | "未跟踪" | "未暂存" | undefined {
  if (flags.untracked) return "未跟踪";
  if (flags.staged && !flags.unstaged) return "已暂存";
  if (flags.unstaged) return "未暂存";
  return undefined;
}

export function ptyReasonLabelZh(reason?: string): string {
  const trimmed = reason?.trim();
  if (!trimmed) return "";
  if (trimmed === "Ready") return "已就绪";
  if (trimmed === "Running") return "运行中";
  if (trimmed === "Working") return "执行中";
  if (trimmed === "Idle") return "空闲";
  if (trimmed === "Done") return "已完成";
  if (trimmed === "Approve") return "待审批";
  if (trimmed === "Password") return "需要密码";
  if (trimmed === "Exited") return "已退出";
  if (trimmed === "Shell") return "终端";
  if (trimmed.startsWith("Running · ")) return `运行中 · ${trimmed.slice("Running · ".length)}`;
  if (trimmed.startsWith("Exit ")) return `退出 ${trimmed.slice("Exit ".length)}`;
  return trimmed;
}

const UPSTREAM_ERROR_MAP: Readonly<Record<string, string>> = {
  "Select a model before creating a session.": "请先在设置中选择模型，再创建会话。",
  "Configure a provider endpoint before listing models.": "请先配置模型来源的 API 地址，再刷新模型列表。",
  "Configure a provider endpoint before continuing.": "请先在「模型与来源」中配置有效的模型来源。",
  "Configure a valid provider endpoint and timeout.": "请配置有效的模型服务地址与超时时间。",
  "Settings are currently locked.": "设置正在保存中，请稍后重试。",
  "This session is already locked.": "当前会话正在执行中，请稍后重试。",
  "Session is already running.": "当前会话正在运行中。",
  "Projects store is currently locked.": "项目存储正忙，请稍后重试。",
  "Target session has no active run.": "目标会话当前没有运行中的任务。",
  "Work item was not found.": "未找到对应的工作项。",
  "Trigger was not found.": "未找到对应的触发器。",
  "Thread was not found.": "未找到对应的线程。",
  "Suggestion is not pending.": "该建议已处理，不再处于待确认状态。",
  "Work item is stopped.": "该工作项已停止。",
  "Checkpoint not found": "未找到该检查点。",
  "Checkpoint is not restorable.": "该检查点当前不可恢复。",
  "File changed during restore.": "恢复期间文件发生变更，请刷新后重试。",
  "Readonly mode cannot create a worktree.": "只读模式下无法创建独立工作树。",
  "This host does not provide agent worktrees.": "当前主机不支持创建代理工作树。",
  "The repository has no committed HEAD. Commit the parent workspace before creating an isolated agent worktree.": "当前仓库尚无已提交的 HEAD，请先提交一次后再创建独立工作树。",
  "Git could not be started.": "无法启动 Git，请检查本机 Git 环境。",
  "Agent worktree Git command timed out.": "工作树 Git 操作超时，请重试。",
  "Workspace must be a nonempty path.": "工作区路径不能为空。",
  "Workspace is not accessible.": "无法访问该工作区路径。",
  "Workspace must be a directory.": "工作区路径必须是一个有效目录。",
  "MCP server was not found.": "未找到该 MCP 服务。",
  "MCP server is not registered or not enabled.": "该 MCP 服务未注册或未启用。",
  "The provider resource was not found. Check endpoint and model.": "未找到模型服务端点或资源，请检查 API 地址与模型 ID。",
  "The provider connection failed.": "无法连接到模型服务，请检查网络或 API 地址。",
  "The provider request was cancelled.": "模型请求已取消。",
  "Run cancelled.": "运行已取消。",
  "Operation cancelled.": "操作已取消。",
  "This record is already locked.": "当前记录正在被写入，请稍后重试。",
  "Invalid session identifier.": "无效的会话标识。",
  "Invalid session snapshot.": "会话快照数据无效。",
  "Session changed before saving.": "会话状态在保存前已更新，请重试。",
};

export function translateUpstreamErrorZh(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return message;
  const exact = UPSTREAM_ERROR_MAP[trimmed];
  if (exact) return exact;
  if (trimmed.startsWith("The exact model ID was not found in configured sources.")) {
    return "在已配置的模型来源中未找到该精确模型 ID，请检查端点或模型 ID。";
  }
  if (trimmed.startsWith("Session has an owned operation")) {
    return "当前会话有正在进行的独占操作，请稍后重试。";
  }
  const projectMissing = trimmed.match(/^Project "(.+)" was not found\.$/);
  if (projectMissing) {
    return `未找到项目“${projectMissing[1]}”。`;
  }
  return message;
}
