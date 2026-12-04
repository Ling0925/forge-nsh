export type HeaderStageMode = "chat" | "split" | "terminal";

export function nextHeaderStageMode(current: HeaderStageMode, isRegular: boolean): HeaderStageMode {
  if (!isRegular) return current === "chat" ? "terminal" : "chat";
  if (current === "chat") return "split";
  if (current === "split") return "terminal";
  return "chat";
}

export function headerStageActionLabel(current: HeaderStageMode, isRegular: boolean): string {
  if (!isRegular) return current === "chat" ? "切换到终端视图" : "返回对话视图";
  if (current === "chat") return "打开分屏终端（当前：对话视图）";
  if (current === "split") return "切换到终端视图（当前：分屏终端）";
  return "返回对话视图（当前：终端视图）";
}

export function hasUncommittedWorktreeChanges(status: { totalChanged?: number } | undefined): boolean {
  return (status?.totalChanged ?? 0) > 0;
}
