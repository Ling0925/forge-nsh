import { HttpStatusError } from "./protocol";

export async function parseHttpError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
    if (
      typeof body.error === "object" &&
      body.error !== null &&
      "message" in body.error &&
      typeof (body.error as { message?: unknown }).message === "string"
    ) {
      return (body.error as { message: string }).message;
    }
  } catch {
    // Fallback to HTTP status text below.
  }
  return `HTTP ${response.status}`;
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw new HttpStatusError(response.status, await parseHttpError(response));
  return await response.json() as T;
}

export async function postJson<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new HttpStatusError(response.status, await parseHttpError(response));
  return await response.json() as T;
}
