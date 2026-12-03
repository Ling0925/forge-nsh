#!/usr/bin/env node
/**
 * Forge NSH Agent-to-Agent Orchestration CLI & stdio MCP Server.
 *
 * CLI usage:
 *   node scripts/ctl.mjs pane ls [--json]
 *   node scripts/ctl.mjs pane spawn [--cwd <dir>] [--preset <p>] [--cmd <cmd>] [--title <t>] [--thread <id>]
 *   node scripts/ctl.mjs pane send <paneId> <text>
 *   node scripts/ctl.mjs pane read <paneId> [--lines 80]
 *   node scripts/ctl.mjs pane wait <paneId> [--until done,blocked] [--timeout 120]
 *   node scripts/ctl.mjs pane kill <paneId>
 *   node scripts/ctl.mjs herdr status | ls | machines
 *   node scripts/ctl.mjs mcp   # Run as standard JSON-RPC 2.0 stdio MCP server
 */
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultSocket = process.env.FORGE_NSH_CONTROL_SOCKET || join(root, ".forge-nsh", "control.sock");

function callControl(method, params = {}, socketPath = defaultSocket) {
  return new Promise((resolvePromise, rejectPromise) => {
    const conn = createConnection(socketPath);
    const id = String(Date.now()) + "-" + Math.random().toString(16).slice(2, 8);
    let buf = "";
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      conn.destroy();
      if (err) rejectPromise(err);
      else resolvePromise(val);
    };

    conn.on("error", (err) => finish(new Error(`Cannot connect to Forge NSH control socket (${socketPath}): ${err.message}`)));
    conn.on("connect", () => {
      conn.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx < 0) return;
      const line = buf.slice(0, idx);
      try {
        const res = JSON.parse(line);
        if (!res.ok) finish(new Error(res.error || "Control RPC failed"));
        else finish(null, res.result);
      } catch {
        finish(new Error("Malformed control response"));
      }
    });
    conn.on("end", () => finish(new Error("Control socket closed unexpectedly")));
  });
}

const MCP_TOOLS = [
  {
    name: "forge_pane_list",
    description: "List all active persistent terminal panes and their Herdr 4-state status (blocked, working, done, idle).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_pane_spawn",
    description: "Spawn a persistent background terminal or CLI agent pane (shell, claude, codex, opencode, forge, or custom command).",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Optional parent thread/session ID to attach this pane to." },
        cwd: { type: "string", description: "Absolute working directory for the pane." },
        preset: { type: "string", description: "Preset id: shell, claude, codex, opencode, forge." },
        command: { type: "string", description: "Optional shell command to run inside the PTY." },
        title: { type: "string", description: "Display title for the pane." },
      },
    },
  },
  {
    name: "forge_pane_send",
    description: "Send text input (include trailing newline \\n to press Enter) to an active terminal pane.",
    inputSchema: {
      type: "object",
      required: ["paneId", "data"],
      properties: {
        paneId: { type: "string" },
        data: { type: "string" },
      },
    },
  },
  {
    name: "forge_pane_read",
    description: "Read the recent ANSI-stripped output lines of a terminal pane.",
    inputSchema: {
      type: "object",
      required: ["paneId"],
      properties: {
        paneId: { type: "string" },
        lines: { type: "number", description: "Number of recent lines (default 80)." },
      },
    },
  },
  {
    name: "forge_pane_wait",
    description: "Wait until a terminal pane reaches a target state (done or blocked) or exits, returning its tail output.",
    inputSchema: {
      type: "object",
      required: ["paneId"],
      properties: {
        paneId: { type: "string" },
        states: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "number" },
      },
    },
  },
  {
    name: "forge_pane_restart",
    description: "Restart an exited or running terminal pane in place with the same command and working directory.",
    inputSchema: {
      type: "object",
      required: ["paneId"],
      properties: { paneId: { type: "string" } },
    },
  },
  {
    name: "forge_pane_kill",
    description: "Terminate and close a persistent terminal pane.",
    inputSchema: {
      type: "object",
      required: ["paneId"],
      properties: { paneId: { type: "string" } },
    },
  },
  {
    name: "forge_git_status",
    description: "Inspect Git branch, ahead/behind, staged, unstaged, and untracked files for a workspace or worktree path.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute workspace or worktree directory path." } },
    },
  },
  {
    name: "herdr_list",
    description: "List terminals managed by host herdr-core (hc), including remote SSH machines.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "herdr_machines",
    description: "List remote SSH machines configured in host herdr-core (hc).",
    inputSchema: { type: "object", properties: {} },
  },
];

async function runMcpServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  for await (const line of rl) {
    if (!line.trim()) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    const id = req.id;
    const method = req.method;
    if (method === "notifications/initialized" || id === undefined) continue;

    try {
      if (method === "initialize") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: req.params?.protocolVersion || "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "forge-nsh-orchestrator", version: "0.1.0" },
          },
        });
        continue;
      }
      if (method === "ping") {
        send({ jsonrpc: "2.0", id, result: {} });
        continue;
      }
      if (method === "tools/list") {
        send({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
        continue;
      }
      if (method === "tools/call") {
        const name = req.params?.name;
        const args = req.params?.arguments ?? {};
        const methodMap = {
          forge_pane_list: "panes.list",
          forge_pane_spawn: "panes.spawn",
          forge_pane_send: "panes.send",
          forge_pane_read: "panes.read",
          forge_pane_wait: "panes.wait",
          forge_pane_restart: "panes.restart",
          forge_pane_kill: "panes.kill",
          forge_git_status: "git.status",
          herdr_list: "herdr.list",
          herdr_machines: "herdr.machines",
        };
        const ctlMethod = methodMap[name];
        if (!ctlMethod) throw new Error(`Unknown tool: ${name}`);
        const data = await callControl(ctlMethod, args);
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          },
        });
        continue;
      }
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        },
      });
    }
  }
}

function flagValue(args, name) {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const sub = args[1];
  const socketPath = flagValue(args, "--socket") ?? defaultSocket;

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log([
      "forge-nsh ctl — Agent-to-Agent Orchestration CLI & MCP Server",
      "",
      "Commands:",
      "  pane ls [--json]",
      "  pane spawn [--cwd DIR] [--preset shell|claude|codex|opencode|forge] [--cmd CMD] [--title TITLE] [--thread ID]",
      "  pane send <paneId> <text>",
      "  pane read <paneId> [--lines 80]",
      "  pane wait <paneId> [--until done,blocked] [--timeout 120]",
      "  pane restart <paneId>",
      "  pane kill <paneId>",
      "  git status [DIR]",
      "  herdr status | ls | machines",
      "  mcp    Start JSON-RPC 2.0 stdio MCP server",
    ].join("\n"));
    return;
  }

  if (cmd === "mcp") {
    await runMcpServer();
    return;
  }

  if (cmd === "ping") {
    console.log(JSON.stringify(await callControl("ping", {}, socketPath), null, 2));
    return;
  }

  if (cmd === "pane") {
    if (sub === "ls") {
      const res = await callControl("panes.list", {}, socketPath);
      console.log(JSON.stringify(res.panes, null, 2));
      return;
    }
    if (sub === "spawn") {
      const res = await callControl("panes.spawn", {
        threadId: flagValue(args, "--thread"),
        cwd: flagValue(args, "--cwd") ?? process.cwd(),
        preset: flagValue(args, "--preset") ?? "shell",
        command: flagValue(args, "--cmd"),
        title: flagValue(args, "--title"),
      }, socketPath);
      console.log(JSON.stringify(res.pane, null, 2));
      return;
    }
    if (sub === "send") {
      const paneId = args[2];
      const text = args.slice(3).join(" ");
      if (!paneId) throw new Error("Usage: pane send <paneId> <text>");
      const res = await callControl("panes.send", { paneId, data: text.endsWith("\n") ? text : `${text}\n` }, socketPath);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (sub === "read") {
      const paneId = args[2];
      if (!paneId) throw new Error("Usage: pane read <paneId> [--lines 80]");
      const lines = Number(flagValue(args, "--lines") ?? "80");
      const res = await callControl("panes.read", { paneId, lines }, socketPath);
      process.stdout.write(res.text + "\n");
      return;
    }
    if (sub === "wait") {
      const paneId = args[2];
      if (!paneId) throw new Error("Usage: pane wait <paneId> [--until done,blocked] [--timeout 120]");
      const until = (flagValue(args, "--until") ?? "done,blocked").split(",").map((s) => s.trim()).filter(Boolean);
      const timeoutSec = Number(flagValue(args, "--timeout") ?? "120");
      const res = await callControl("panes.wait", { paneId, states: until, timeoutMs: timeoutSec * 1000 }, socketPath);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (sub === "restart") {
      const paneId = args[2];
      if (!paneId) throw new Error("Usage: pane restart <paneId>");
      console.log(JSON.stringify(await callControl("panes.restart", { paneId }, socketPath), null, 2));
      return;
    }
    if (sub === "kill") {
      const paneId = args[2];
      if (!paneId) throw new Error("Usage: pane kill <paneId>");
      console.log(JSON.stringify(await callControl("panes.kill", { paneId }, socketPath), null, 2));
      return;
    }
  }

  if (cmd === "git") {
    if (sub === "status") {
      const dir = args[2] && !args[2].startsWith("--") ? args[2] : process.cwd();
      console.log(JSON.stringify(await callControl("git.status", { path: dir }, socketPath), null, 2));
      return;
    }
  }

  if (cmd === "herdr") {
    if (sub === "status") return console.log(JSON.stringify(await callControl("herdr.status", {}, socketPath), null, 2));
    if (sub === "ls") return console.log(JSON.stringify(await callControl("herdr.list", {}, socketPath), null, 2));
    if (sub === "machines") return console.log(JSON.stringify(await callControl("herdr.machines", {}, socketPath), null, 2));
  }

  throw new Error(`Unknown command: ${args.join(" ")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
