export interface SaveStatus {
  state: "idle" | "saving" | "saved" | "error";
  message?: string;
}

export const idleStatus: SaveStatus = { state: "idle" };

/** Forge endpoints are complete HTTP(S) base URLs without credentials/query/fragment. */
export function endpointProblem(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "请输入模型来源的 API 基础地址。";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "请输入完整的 http(s) URL，例如 https://api.example.com/v1。";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "仅支持 http 或 https 协议的 URL。";
  }
  if (url.username || url.password) return "请勿在 URL 中包含账号或凭据。";
  if (url.search || url.hash) return "请移除 URL 中的查询参数或锚点片段。";
  return "";
}

export function parseIntegerOption(
  raw: string,
  label: string,
  min: number,
  max: number,
  allowBlank = false,
): { value?: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowBlank) return { value: null };
    return { error: `${label}：请输入整数。` };
  }
  if (!/^\d+$/.test(trimmed)) return { error: `${label}：请输入正整数。` };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: `${label}：请输入 ${min.toLocaleString()} 到 ${max.toLocaleString()} 之间的整数。` };
  }
  return { value };
}

export function formatTokenShort(tokens: number): string {
  if (tokens >= 1_000_000) {
    const value = tokens / 1_000_000;
    return `${Number.isInteger(value) ? value : value.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1000) {
    const value = tokens / 1000;
    return `${Number.isInteger(value) ? value : value.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(tokens);
}
