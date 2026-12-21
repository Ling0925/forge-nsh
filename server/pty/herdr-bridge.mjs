import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findBinary } from "./find-binary.mjs";
import { assertSafeArgv } from "./manager.mjs";

const execFileAsync = promisify(execFile);

async function runHc(hcBin, args, timeoutMs = 15000) {
  try {
    const res = await execFileAsync(hcBin, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: process.env,
    });
    return { ok: true, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  } catch (error) {
    const err = error ?? {};
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : (err.message ?? String(error)),
    };
  }
}

function tryJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function normalizeTerminals(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.terminals)
      ? raw.terminals
      : Array.isArray(raw?.items)
        ? raw.items
        : [];
  return list.map((item) => ({
    id: String(item.id ?? item.address ?? item.name ?? ""),
    name: String(item.name ?? item.title ?? item.id ?? "terminal"),
    machine: String(item.machine ?? item.host ?? "local"),
    state: String(item.state ?? item.status ?? "idle"),
    command: String(item.command ?? item.program ?? item.cmd ?? ""),
    cwd: typeof item.cwd === "string" ? item.cwd : undefined,
  })).filter((item) => item.id.length > 0);
}

function normalizeMachines(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.machines)
      ? raw.machines
      : Array.isArray(raw?.items)
        ? raw.items
        : [];
  return list.map((item) => ({
    id: String(item.name ?? item.id ?? item.label ?? ""),
    target: String(item.target ?? item.host ?? item.address ?? ""),
    status: String(item.status ?? item.state ?? "configured"),
  })).filter((item) => item.id.length > 0);
}

/**
 * Optional Herdr (`hc`) bridge adapter (ADR-1).
 * Automatically detects `hc` on the host, exposing local + SSH remote machines
 * and allowing interactive attachment via PTY (`hc attach <id>`).
 */
export async function createHerdrBridge({ ptyManager }) {
  const hcBin = await findBinary("hc");
  let statusPromise;
  let terminalsInFlight;
  let machinesInFlight;

  async function status() {
    if (!hcBin) {
      return { available: false, binary: undefined, version: undefined };
    }
    if (!statusPromise) {
      statusPromise = runHc(hcBin, ["--version"], 4000).then((ver) => ({
        available: true,
        binary: hcBin,
        version: ver.ok ? ver.stdout.trim() : undefined,
      }));
    }
    return { ...(await statusPromise) };
  }

  async function listTerminals() {
    if (!hcBin) return { available: false, terminals: [] };
    if (!terminalsInFlight) {
      terminalsInFlight = (async () => {
        const res = await runHc(hcBin, ["ls", "--all", "--json"], 8000);
        if (!res.ok) {
          return { available: true, terminals: [], error: (res.stderr || res.stdout).trim() || "hc ls failed" };
        }
        return {
          available: true,
          terminals: normalizeTerminals(tryJson(res.stdout, [])),
        };
      })().finally(() => {
        terminalsInFlight = undefined;
      });
    }
    return terminalsInFlight;
  }

  async function listMachines() {
    if (!hcBin) return { available: false, machines: [] };
    if (!machinesInFlight) {
      machinesInFlight = (async () => {
        const res = await runHc(hcBin, ["machine", "ls", "--json"], 8000);
        if (!res.ok) {
          return { available: true, machines: [], error: (res.stderr || res.stdout).trim() || "hc machine ls failed" };
        }
        return {
          available: true,
          machines: normalizeMachines(tryJson(res.stdout, [])),
        };
      })().finally(() => {
        machinesInFlight = undefined;
      });
    }
    return machinesInFlight;
  }

  async function runTerminal({ command, argv, machine, task }) {
    if (!hcBin) throw new Error("herdr-core (hc) is not installed on this host");
    const program = argv === undefined ? [typeof command === "string" && command.trim() ? command.trim() : "bash"] : argv;
    assertSafeArgv(program);
    const args = ["run", "--bg", "--json"];
    if (typeof machine === "string" && machine.trim() && machine !== "local") {
      const target = machine.trim();
      if (target.startsWith("-") || target.includes("\0")) throw new Error("Invalid Herdr machine identifier");
      args.push("--on", target);
    }
    args.push("--", ...program);
    if (typeof task === "string" && task.trim()) args.push(task.trim());

    const res = await runHc(hcBin, args, 15000);
    if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "hc run failed");
    return tryJson(res.stdout, { raw: res.stdout.trim() });
  }

  async function attachTerminal({ target, threadId, workspace, cwd }) {
    if (!hcBin) throw new Error("herdr-core (hc) is not installed on this host");
    const id = typeof target === "string" ? target.trim() : "";
    if (!id || id.startsWith("-") || !/^[a-zA-Z0-9._:@/-]+$/.test(id)) {
      throw new Error("Invalid Herdr terminal identifier");
    }
    return ptyManager.spawnPane({
      threadId,
      workspace,
      cwd,
      argv: [hcBin, "attach", id],
      hasInitialCommand: false,
      title: `hc:${id}`,
    });
  }

  async function killTerminal(target) {
    if (!hcBin) throw new Error("herdr-core (hc) is not installed on this host");
    const id = typeof target === "string" ? target.trim() : "";
    if (!id || id.startsWith("-") || !/^[a-zA-Z0-9._:@/-]+$/.test(id)) {
      throw new Error("Invalid Herdr terminal identifier");
    }
    const res = await runHc(hcBin, ["kill", id], 8000);
    if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "hc kill failed");
    return { ok: true, id };
  }

  return {
    available: Boolean(hcBin),
    binary: hcBin,
    status,
    listTerminals,
    listMachines,
    runTerminal,
    attachTerminal,
    killTerminal,
  };
}
