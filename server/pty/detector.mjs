/**
 * Herdr-inspired Agent-Native 4-State Detector for PTY Panes.
 * Combines foreground process inspection, output activity silence windows,
 * OSC notification signals, and screen-tail prompt heuristics.
 */

// Strip ANSI CSI/OSC escape sequences to inspect human-visible screen tail.
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_SINGLE_RE = /\x1b[@-Z\\-_]/g;

const OSC_NOTIFY_RE = /\x1b\](?:9|777);([^\x07\x1b]*)(?:\x07|\x1b\\)/;

const BLOCKED_PATTERNS = [
  { re: /\b(?:allow|approve|permit|confirm|proceed)\b.*\?|\[\s*[yY]\s*\/\s*[nN]\s*\]|\(\s*[yY]\s*\/\s*[nN]\s*\)/i, reason: "Approve" },
  { re: /\b(?:do you want to|would you like to|run this command|make this edit|press enter to continue|waiting for (?:input|approval|permission))\b/i, reason: "Approve" },
  { re: /\b(?:allow once|allow always|allow for this session|yes,\s*allow|deny|reject|accept edits?|esc to cancel)\b/i, reason: "Approve" },
  { re: /(?:^|\n)\s*[❯›>]?\s*1\.\s*(?:yes|allow|approve|confirm)\b/i, reason: "Approve" },
  { re: /(?:password|passphrase)\s*:/i, reason: "Password" },
];

const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const AGENT_IDLE_PROMPT_RE = /(?:^|\n)\s*(?:>|❯|›|»|claude>|codex>|opencode>|forge>)\s*(?:\?\s*for shortcuts.*)?$/i;

function stripAnsi(text) {
  return text
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_SINGLE_RE, "")
    .replace(/\r/g, "");
}

export function createPaneDetector({ isAgentPreset }) {
  let screenTail = "";
  let fgComm = "";
  let fgIsShell = !isAgentPreset;
  let hadWork = false;
  let settledAt = 0;
  let lastOutputAt = 0;
  let lastInputAt = 0;
  let exited = false;
  let exitCode = null;
  let oscNotice = "";

  function onOutput(rawText) {
    lastOutputAt = Date.now();
    const oscMatch = rawText.match(OSC_NOTIFY_RE);
    if (oscMatch?.[1]) {
      oscNotice = oscMatch[1].trim().slice(0, 48);
    }
    const clean = stripAnsi(rawText);
    if (clean) {
      screenTail = (screenTail + clean).slice(-4096);
    }
    if (!fgIsShell || isAgentPreset) {
      hadWork = true;
    }
  }

  function onInput() {
    lastInputAt = Date.now();
    oscNotice = "";
    settledAt = Date.now();
  }

  function onForeground({ comm, shell }) {
    const prevWasActive = !fgIsShell;
    fgComm = comm || "";
    fgIsShell = Boolean(shell);
    if (!fgIsShell) {
      hadWork = true;
    } else if (prevWasActive && hadWork) {
      // Returned to shell after running a command.
      lastOutputAt = Date.now();
    }
  }

  function onExit({ code }) {
    exited = true;
    exitCode = code;
  }

  function settle() {
    settledAt = Date.now();
    oscNotice = "";
  }

  function evaluate(now = Date.now()) {
    if (exited) {
      if (exitCode !== null && exitCode !== 0 && settledAt < lastOutputAt) {
        return { state: "blocked", reason: `Exit ${exitCode}`, fgComm };
      }
      if (hadWork && settledAt < lastOutputAt) {
        return { state: "done", reason: "Exited", fgComm };
      }
      return { state: "idle", reason: "Exited", fgComm };
    }

    const silenceMs = lastOutputAt > 0 ? now - lastOutputAt : Infinity;
    const recentTail = screenTail.split("\n").slice(-14).join("\n");

    // 1. Explicit OSC notification or interactive approval/confirmation prompt after short output pause.
    if (oscNotice && settledAt < lastOutputAt) {
      return { state: "blocked", reason: oscNotice || "Attention", fgComm };
    }
    if (silenceMs >= 650 && settledAt < lastOutputAt) {
      for (const rule of BLOCKED_PATTERNS) {
        if (rule.re.test(recentTail)) {
          return { state: "blocked", reason: rule.reason, fgComm };
        }
      }
    }

    // 2. Actively emitting output or running a foreground non-shell command.
    if (!fgIsShell) {
      const lastLines = recentTail.split("\n").slice(-4).join("\n");
      const hasActiveSpinner = SPINNER_RE.test(lastLines) && silenceMs < 4000;
      // If an agent CLI has paused at its idle prompt for >1.8s after producing output, classify as done (ready for review).
      if (!hasActiveSpinner && isAgentPreset && hadWork && silenceMs >= 1800 && AGENT_IDLE_PROMPT_RE.test(recentTail)) {
        if (settledAt >= lastOutputAt) {
          return { state: "idle", reason: fgComm || "Ready", fgComm };
        }
        return { state: "done", reason: "Ready", fgComm };
      }
      if (silenceMs < 3000 || !isAgentPreset) {
        return { state: "working", reason: fgComm ? `Running · ${fgComm}` : "Working", fgComm };
      }
      return { state: "working", reason: fgComm || "Running", fgComm };
    }

    // 3. Shell returned to idle prompt after prior work.
    if (hadWork && settledAt < lastOutputAt && now - lastInputAt > 1200) {
      return { state: "done", reason: "Ready", fgComm };
    }

    return { state: "idle", reason: fgComm || "Shell", fgComm };
  }

  return {
    onOutput,
    onInput,
    onForeground,
    onExit,
    settle,
    evaluate,
    getScreenTail: () => screenTail,
  };
}
