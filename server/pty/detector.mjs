/**
 * Herdr-inspired Agent-Native 4-State Detector for PTY Panes.
 * Combines foreground process inspection, output activity, OSC notifications,
 * and prompts near the visible end of the screen.
 */

// Keep incomplete CSI/OSC tokens across PTY reads, including a split ST terminator.
const SCREEN_TOKEN_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$)|\x1b[^\r\n]|\r|\n|[^\x1b\r\n]+/g;
const OSC_NOTIFY_RE = /^\x1b\](?:9|777);([^\x07\x1b]+)(?:\x07|\x1b\\)$/;

const BLOCKED_PATTERNS = [
  { re: /\b(?:allow|approve|permit|confirm|proceed)\b.*\?|\[\s*y\s*\/\s*n\s*\]|\(\s*y\s*\/\s*n\s*\)/i, reason: "Approve" },
  { re: /\b(?:do you want to|would you like to)\b.*\?|\b(?:press enter to continue|waiting for (?:input|approval|permission))\b/i, reason: "Approve" },
  { re: /\b(?:allow once|allow always|allow for this session|yes,\s*allow)\b|\baccept edits?\s*\?/i, reason: "Approve" },
  { re: /(?:^|\n)\s*[❯›>]?\s*1\.\s*(?:yes|allow|approve|confirm)\b/i, reason: "Approve" },
  { re: /(?:^|\s)(?:password|passphrase)\s*:\s*$/im, reason: "Password" },
];

const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const AGENT_IDLE_PROMPT_LINE_RE = /^(?:>|❯|›|»|claude>|codex>|opencode>|forge>)(?:\s*(?:\?\s*for shortcuts.*)?)?$/i;
const TUI_DIVIDER_RE = /^[\s─━═\-=_·•│┌┐└┘├┤┬┴┼]+$/;
const TUI_STATUS_FOOTER_RE =
  /\bshift\+tab\s+to\s+cycle\b|(?:^|[\s⏵›>»·|])(?:auto-)?accept edits?\s+on\b|\bbypass permissions\b|\?\s*for\s+shortcuts\b|\besc\s+to\s+(?:interrupt|cancel)\b|\bctrl\+[a-z]\b|\btab\s+to\s+(?:toggle|switch|cycle)\b|·.*(?:\b(?:tokens?|context|ctx|claude|codex|gpt|opus|sonnet|haiku|gemini)\b|\d+%)/i;

function isTuiFooterOrDivider(line) {
  return !line || TUI_DIVIDER_RE.test(line) || TUI_STATUS_FOOTER_RE.test(line);
}

function hasAgentIdlePrompt(screenTail) {
  const recent = screenTail
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-5);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const line = recent[i];
    if (AGENT_IDLE_PROMPT_LINE_RE.test(line)) return true;
    if (isTuiFooterOrDivider(line)) continue;
    return false;
  }
  return false;
}

function findTailSliceStart(rawText, clampedLines) {
  let newlineCount = 0;
  let searchEnd = rawText.length - 1;
  let candidateStart = 0;

  while (searchEnd >= 0) {
    const nlIndex = rawText.lastIndexOf("\n", searchEnd);
    if (nlIndex < 0) {
      candidateStart = 0;
      break;
    }
    newlineCount += 1;
    if (newlineCount < clampedLines) {
      searchEnd = nlIndex - 1;
      continue;
    }
    // Verify nlIndex is not inside an OSC sequence (\x1b]... without terminating \x07 or \x1b\\).
    if (nlIndex > 0) {
      const lastEsc = rawText.lastIndexOf("\x1b", nlIndex - 1);
      if (
        lastEsc >= 0 &&
        rawText.charCodeAt(lastEsc + 1) === 0x5d &&
        rawText.lastIndexOf("\x07", nlIndex - 1) < lastEsc
      ) {
        newlineCount -= 1;
        searchEnd = lastEsc - 1;
        continue;
      }
    }
    candidateStart = nlIndex + 1;
    break;
  }

  // Narrow further if an unescaped clear-screen (\x1b[2J or \x1b[3J) appears inside the candidate tail.
  const tail = candidateStart > 0 ? rawText.slice(candidateStart) : rawText;
  let clearSearchEnd = tail.length - 1;
  while (clearSearchEnd >= 3) {
    const jIndex = tail.lastIndexOf("J", clearSearchEnd);
    if (jIndex < 3) break;
    const prev = tail.charCodeAt(jIndex - 1);
    if (
      (prev === 0x32 || prev === 0x33) &&
      tail.charCodeAt(jIndex - 2) === 0x5b &&
      tail.charCodeAt(jIndex - 3) === 0x1b &&
      (jIndex === 3 || tail.charCodeAt(jIndex - 4) !== 0x1b)
    ) {
      return candidateStart + jIndex - 3;
    }
    clearSearchEnd = jIndex - 1;
  }

  return candidateStart;
}

function tokenizeTailSlice(text) {
  const lines = [""];
  let carriageReturn = false;
  let sawClearScreen = false;
  for (const [token, incomplete] of text.matchAll(SCREEN_TOKEN_RE)) {
    if (incomplete) continue;
    if (token === "\x1b[2J" || token === "\x1b[3J") {
      lines.length = 1;
      lines[0] = "";
      carriageReturn = false;
      sawClearScreen = true;
    } else if (token === "\x1b[2K" || (carriageReturn && /^\x1b\[0?K$/.test(token))) {
      lines[lines.length - 1] = "";
      carriageReturn = false;
    } else if (token.startsWith("\x1b")) {
      continue;
    } else if (token === "\r") {
      carriageReturn = true;
    } else if (token === "\n") {
      carriageReturn = false;
      lines.push("");
    } else {
      if (carriageReturn) {
        lines[lines.length - 1] = "";
        carriageReturn = false;
      }
      lines[lines.length - 1] += token;
    }
  }
  return { lines, sawClearScreen };
}

export function stripAnsiForTailWithMeta(rawText, { maxLines = 500, maxChars = 32 * 1024 } = {}) {
  if (!rawText) return { text: "", lineCount: 0, sawClearScreen: false };
  const clampedLines = Math.max(1, Math.min(500, Number(maxLines) || 80));
  const sliceStart = findTailSliceStart(rawText, clampedLines);
  const candidate = sliceStart > 0 ? rawText.slice(sliceStart) : rawText;
  let { lines, sawClearScreen } = tokenizeTailSlice(candidate);
  if (sliceStart > 0 && !sawClearScreen && lines.length < clampedLines) {
    ({ lines, sawClearScreen } = tokenizeTailSlice(rawText));
  }
  let joined = lines.slice(-clampedLines).join("\n");
  if (joined.length > maxChars) {
    joined = joined.slice(-maxChars);
    const firstNewline = joined.indexOf("\n");
    if (firstNewline >= 0 && firstNewline < joined.length - 1) {
      joined = joined.slice(firstNewline + 1);
    }
  }
  return { text: joined, lineCount: lines.length, sawClearScreen };
}

export function stripAnsiForTail(rawText, options) {
  return stripAnsiForTailWithMeta(rawText, options).text;
}

export function createPaneDetector({ isAgentPreset, hasInitialCommand = false }) {
  let screenTail = "";
  let carriageReturn = false;
  let partialEscape = "";
  let fgComm = "";
  let fgIsShell = !isAgentPreset;
  let hadWork = hasInitialCommand;
  let lastOutputAt = 0;
  let lastInputAt = 0;
  let unsettledOutput = false;
  let settledAt = 0;
  let exitedAt = null;
  let exitAcknowledged = false;
  let exitCode = null;
  let oscNotice = "";

  function onOutput(rawText) {
    if (!rawText) return;
    lastOutputAt = Date.now();
    unsettledOutput = true;
    const text = partialEscape + rawText;
    partialEscape = "";
    const pending = [];
    let pendingLen = 0;

    function eraseLine() {
      const evicted = Math.max(0, screenTail.length + pendingLen - 4096);
      let afterLen = 0;
      let nlIndex = -1;
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (pending[i] === "\n") {
          nlIndex = i;
          break;
        }
        afterLen += pending[i].length;
      }

      if (nlIndex >= 0) {
        if (afterLen >= 4096) {
          screenTail = "";
          pending.length = 0;
          pendingLen = 0;
        } else {
          pending.length = nlIndex + 1;
          pendingLen -= afterLen;
          if (evicted > 0) {
            if (evicted < screenTail.length) {
              screenTail = screenTail.slice(evicted);
            } else {
              let drop = evicted - screenTail.length;
              screenTail = "";
              pendingLen -= drop;
              let startIdx = 0;
              while (startIdx < pending.length && drop >= pending[startIdx].length) {
                drop -= pending[startIdx].length;
                startIdx += 1;
              }
              if (startIdx > 0) pending.splice(0, startIdx);
              if (drop > 0 && pending.length > 0) pending[0] = pending[0].slice(drop);
            }
          }
        }
      } else {
        const lastNl = screenTail.lastIndexOf("\n");
        screenTail = lastNl >= evicted ? screenTail.slice(evicted, lastNl + 1) : "";
        pending.length = 0;
        pendingLen = 0;
      }
      carriageReturn = false;
    }

    for (const [token, incomplete] of text.matchAll(SCREEN_TOKEN_RE)) {
      if (incomplete) {
        // A control string should never retain an unbounded amount of output.
        partialEscape = incomplete.length <= 4096 ? incomplete : "";
      } else if (token === "\x1b[2J" || token === "\x1b[3J") {
        screenTail = "";
        pending.length = 0;
        pendingLen = 0;
        carriageReturn = false;
        oscNotice = "";
      } else if (token === "\x1b[2K" || (carriageReturn && /^\x1b\[0?K$/.test(token))) {
        eraseLine();
      } else if (token.startsWith("\x1b")) {
        if (token.charCodeAt(1) === 0x5d) {
          const notice = token.match(OSC_NOTIFY_RE)?.[1];
          if (notice) oscNotice = notice.trim().slice(0, 48);
        }
      } else if (token === "\r") {
        carriageReturn = true;
      } else {
        if (carriageReturn && token !== "\n") eraseLine();
        carriageReturn = false;
        pending.push(token);
        pendingLen += token.length;
      }
    }

    if (pendingLen > 0) {
      if (pendingLen >= 4096) {
        screenTail = pending.join("").slice(-4096);
      } else {
        const keep = 4096 - pendingLen;
        screenTail = (screenTail.length > keep ? screenTail.slice(-keep) : screenTail) + pending.join("");
      }
    }
    if (!isAgentPreset && !fgIsShell) hadWork = true;
  }

  function onInput() {
    lastInputAt = Date.now();
    if (isAgentPreset) hadWork = true;
    settle();
  }

  function onForeground({ comm, shell }) {
    const prevWasActive = !fgIsShell;
    fgComm = comm || "";
    fgIsShell = Boolean(shell);
    if (!isAgentPreset && !fgIsShell) hadWork = true;
    if (fgIsShell && prevWasActive && hadWork) {
      // Returned to shell after running a foreground command, possibly without output.
      lastOutputAt = Date.now();
      unsettledOutput = true;
    }
  }

  function onExit({ code }) {
    exitedAt = Date.now();
    exitCode = code;
    // Preserve event order when the last input and exit share the same millisecond.
    exitAcknowledged = false;
  }

  function settle() {
    settledAt = Date.now();
    if (exitedAt !== null) exitAcknowledged = true;
    unsettledOutput = false;
    oscNotice = "";
  }

  function evaluate(now = Date.now()) {
    if (exitedAt !== null) {
      if (exitCode !== null && exitCode !== 0 && !exitAcknowledged && settledAt <= exitedAt) {
        return { state: "blocked", reason: `Exit ${exitCode}`, fgComm };
      }
      if (hadWork && unsettledOutput) {
        return { state: "done", reason: "Exited", fgComm };
      }
      return { state: "idle", reason: "Exited", fgComm };
    }

    const silenceMs = lastOutputAt > 0 ? now - lastOutputAt : Infinity;
    if (oscNotice && unsettledOutput) {
      return { state: "blocked", reason: oscNotice, fgComm };
    }
    const lastLines = screenTail.split("\n").slice(-4).join("\n");
    const hasActiveSpinner = SPINNER_RE.test(lastLines) && silenceMs < 4000;
    if (!hasActiveSpinner && silenceMs >= 650 && unsettledOutput) {
      const recentTail = screenTail
        .split("\n")
        .filter((line) => line.trim())
        .slice(-5)
        .filter((line) => !isTuiFooterOrDivider(line.trim()))
        .join("\n");
      for (const rule of BLOCKED_PATTERNS) {
        if (rule.re.test(recentTail)) return { state: "blocked", reason: rule.reason, fgComm };
      }
    }

    if (!fgIsShell) {
      if (isAgentPreset && !hadWork && !hasActiveSpinner) {
        return { state: "idle", reason: fgComm || "Ready", fgComm };
      }
      if (!hasActiveSpinner && isAgentPreset && silenceMs >= 1800 && hasAgentIdlePrompt(screenTail)) {
        return unsettledOutput
          ? { state: "done", reason: "Ready", fgComm }
          : { state: "idle", reason: fgComm || "Ready", fgComm };
      }
      if (silenceMs < 3000 || !isAgentPreset) {
        return { state: "working", reason: fgComm ? `Running · ${fgComm}` : "Working", fgComm };
      }
      return { state: "working", reason: fgComm || "Running", fgComm };
    }

    if (hadWork && unsettledOutput && now - lastInputAt > 1200) {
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
