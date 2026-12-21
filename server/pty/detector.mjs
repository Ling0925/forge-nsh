/**
 * Herdr-inspired Agent-Native 4-State Detector for PTY Panes.
 * Combines foreground process inspection, output activity, OSC notifications,
 * and prompts near the visible end of the screen.
 */

const MAX_SCREEN_TAIL = 4096;

const TOK_TEXT = 0;
const TOK_NEWLINE = 1;
const TOK_CR = 2;
const TOK_CLEAR = 3;
const TOK_ERASE_LINE = 4;
const TOK_ERASE_LINE_CR = 5;
const TOK_OSC = 6;
const TOK_INCOMPLETE = 7;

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

function getLastLines(text, maxLines) {
  if (!text) return "";
  let end = text.length;
  let count = 0;
  while (count < maxLines) {
    const nl = text.lastIndexOf("\n", end - 1);
    if (nl < 0) return text;
    count += 1;
    if (count === maxLines) return text.slice(nl + 1);
    end = nl;
    if (end === 0) return text;
  }
  return text;
}

function getRecentNonEmptyLines(text, maxLines) {
  const result = [];
  if (!text) return result;
  let end = text.length;
  while (end > 0 && result.length < maxLines) {
    const nl = text.lastIndexOf("\n", end - 1);
    const line = text.slice(nl + 1, end).trim();
    if (line) result.push(line);
    if (nl < 0) break;
    end = nl;
  }
  return result;
}

function hasAgentIdlePrompt(recentReversed) {
  for (let i = 0; i < recentReversed.length; i += 1) {
    const line = recentReversed[i];
    if (AGENT_IDLE_PROMPT_LINE_RE.test(line)) return true;
    if (isTuiFooterOrDivider(line)) continue;
    return false;
  }
  return false;
}

/**
 * Single-pass character-code scanner for terminal output.
 * Preserves CSI, OSC, incomplete trailing escapes, malformed 2-byte escape fallback,
 * lone ESC before CR/LF, CR, LF, and plain text spans without regex allocations.
 */
function scanScreenTokens(text, onToken, state) {
  const len = text.length;
  let i = 0;
  let nextEsc = text.indexOf("\x1b", 0);
  if (nextEsc < 0) nextEsc = len;
  let nextCr = text.indexOf("\r", 0);
  if (nextCr < 0) nextCr = len;
  let nextLf = text.indexOf("\n", 0);
  if (nextLf < 0) nextLf = len;

  while (i < len) {
    let next = nextEsc < nextCr ? nextEsc : nextCr;
    if (nextLf < next) next = nextLf;
    if (next > i) {
      onToken(state, TOK_TEXT, i, next);
      i = next;
      if (i >= len) break;
    }

    if (i === nextEsc) {
      if (i + 1 === len) {
        onToken(state, TOK_INCOMPLETE, i, len);
        break;
      }
      const nextCh = text.charCodeAt(i + 1);
      if (nextCh === 0x5b) {
        // CSI: \x1b[[0-?]*[ -/]*[@-~]
        let j = i + 2;
        let ch = 0;
        while (j < len) {
          ch = text.charCodeAt(j);
          if (ch < 0x30 || ch > 0x3f) break;
          j += 1;
        }
        if (j < len && ch >= 0x20 && ch <= 0x2f) {
          j += 1;
          while (j < len) {
            ch = text.charCodeAt(j);
            if (ch < 0x20 || ch > 0x2f) break;
            j += 1;
          }
        }
        if (j === len) {
          onToken(state, TOK_INCOMPLETE, i, len);
          break;
        }
        if (ch >= 0x40 && ch <= 0x7e) {
          if (ch === 0x4a && j - i === 3) {
            const p = text.charCodeAt(i + 2);
            if (p === 0x32 || p === 0x33) onToken(state, TOK_CLEAR, i, j + 1);
          } else if (ch === 0x4b) {
            if (j - i === 3 && text.charCodeAt(i + 2) === 0x32) {
              onToken(state, TOK_ERASE_LINE, i, j + 1);
            } else if (j - i === 2 || (j - i === 3 && text.charCodeAt(i + 2) === 0x30)) {
              onToken(state, TOK_ERASE_LINE_CR, i, j + 1);
            }
          }
          i = j + 1;
        } else {
          // Malformed CSI falls back to consuming \x1b[
          i += 2;
        }
      } else if (nextCh === 0x5d) {
        // OSC: \x1b][^\x07\x1b]*(?:\x07|\x1b\\)
        let j = i + 2;
        while (j < len) {
          const ch = text.charCodeAt(j);
          if (ch === 0x07 || ch === 0x1b) break;
          j += 1;
        }
        if (j === len) {
          onToken(state, TOK_INCOMPLETE, i, len);
          break;
        }
        if (text.charCodeAt(j) === 0x07) {
          onToken(state, TOK_OSC, i + 2, j);
          i = j + 1;
        } else if (j + 1 === len) {
          onToken(state, TOK_INCOMPLETE, i, len);
          break;
        } else if (text.charCodeAt(j + 1) === 0x5c) {
          onToken(state, TOK_OSC, i + 2, j);
          i = j + 2;
        } else {
          // Malformed OSC with unescaped ESC not followed by \ falls back to consuming \x1b]
          i += 2;
        }
      } else if (nextCh === 0x0d || nextCh === 0x0a) {
        // Lone ESC immediately before CR or LF skips only ESC so CR/LF still runs.
        i += 1;
      } else {
        i += 2;
      }
      nextEsc = text.indexOf("\x1b", i);
      if (nextEsc < 0) nextEsc = len;
      if (nextCr < i) {
        nextCr = text.indexOf("\r", i);
        if (nextCr < 0) nextCr = len;
      }
      if (nextLf < i) {
        nextLf = text.indexOf("\n", i);
        if (nextLf < 0) nextLf = len;
      }
    } else if (i === nextCr) {
      onToken(state, TOK_CR, i, i + 1);
      i += 1;
      nextCr = text.indexOf("\r", i);
      if (nextCr < 0) nextCr = len;
    } else {
      onToken(state, TOK_NEWLINE, i, i + 1);
      i += 1;
      nextLf = text.indexOf("\n", i);
      if (nextLf < 0) nextLf = len;
    }
  }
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

function onStripToken(state, type, start, end) {
  const lines = state.lines;
  if (type === TOK_TEXT) {
    if (state.carriageReturn) {
      lines[lines.length - 1] = "";
      state.carriageReturn = false;
    }
    lines[lines.length - 1] += state.text.slice(start, end);
  } else if (type === TOK_NEWLINE) {
    state.carriageReturn = false;
    lines.push("");
  } else if (type === TOK_CR) {
    state.carriageReturn = true;
  } else if (type === TOK_CLEAR) {
    lines.length = 1;
    lines[0] = "";
    state.carriageReturn = false;
    state.sawClearScreen = true;
  } else if (type === TOK_ERASE_LINE || (type === TOK_ERASE_LINE_CR && state.carriageReturn)) {
    lines[lines.length - 1] = "";
    state.carriageReturn = false;
  }
}

function tokenizeTailSlice(text) {
  const state = { text, lines: [""], carriageReturn: false, sawClearScreen: false };
  scanScreenTokens(text, onStripToken, state);
  return { lines: state.lines, sawClearScreen: state.sawClearScreen };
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

function trimDetectorWindow(s) {
  let excess = (s.screenTail.length - s.screenTailStart) + s.pendingLen - MAX_SCREEN_TAIL;
  if (excess <= 0) return;
  const tailAvail = s.screenTail.length - s.screenTailStart;
  if (excess < tailAvail) {
    s.screenTailStart += excess;
    return;
  }
  excess -= tailAvail;
  s.screenTail = "";
  s.screenTailStart = 0;
  s.pendingLen -= excess;
  const starts = s.pendingStarts;
  const ends = s.pendingEnds;
  let pStart = s.pendingStart;
  let pCount = s.pendingCount;
  let headOff = s.pendingHeadOffset;
  while (pStart < pCount) {
    const st = starts[pStart];
    const entryLen = st < 0 ? 1 : ends[pStart] - st;
    const headAvail = entryLen - headOff;
    if (excess < headAvail) {
      headOff += excess;
      break;
    }
    excess -= headAvail;
    pStart += 1;
    headOff = 0;
  }
  if (pStart >= 512 && pStart * 2 >= pCount) {
    const rem = pCount - pStart;
    for (let k = 0; k < rem; k += 1) {
      starts[k] = starts[pStart + k];
      ends[k] = ends[pStart + k];
    }
    pCount = rem;
    pStart = 0;
  }
  s.pendingStart = pStart;
  s.pendingCount = pCount;
  s.pendingHeadOffset = headOff;
}

function eraseDetectorLine(s) {
  if ((s.screenTail.length - s.screenTailStart) + s.pendingLen > MAX_SCREEN_TAIL) {
    trimDetectorWindow(s);
  }
  const starts = s.pendingStarts;
  const ends = s.pendingEnds;
  const pStart = s.pendingStart;
  let afterLen = 0;
  let nlIndex = -1;
  for (let k = s.pendingCount - 1; k >= pStart; k -= 1) {
    const st = starts[k];
    if (st < 0) {
      nlIndex = k;
      break;
    }
    const entryLen = ends[k] - st;
    afterLen += k === pStart ? entryLen - s.pendingHeadOffset : entryLen;
  }

  if (nlIndex >= 0) {
    s.pendingCount = nlIndex + 1;
    s.pendingLen -= afterLen;
  } else {
    const lastNl = s.screenTail.lastIndexOf("\n");
    if (lastNl >= s.screenTailStart) {
      s.screenTail = s.screenTail.slice(s.screenTailStart, lastNl + 1);
    } else {
      s.screenTail = "";
    }
    s.screenTailStart = 0;
    s.pendingCount = 0;
    s.pendingStart = 0;
    s.pendingHeadOffset = 0;
    s.pendingLen = 0;
  }
  s.carriageReturn = false;
}

function onDetectorToken(s, type, start, end) {
  if (type === TOK_TEXT) {
    if (s.carriageReturn) eraseDetectorLine(s);
    s.carriageReturn = false;
    const spanLen = end - start;
    if (spanLen >= MAX_SCREEN_TAIL) {
      s.screenTail = "";
      s.screenTailStart = 0;
      s.pendingStarts[0] = end - MAX_SCREEN_TAIL;
      s.pendingEnds[0] = end;
      s.pendingCount = 1;
      s.pendingStart = 0;
      s.pendingHeadOffset = 0;
      s.pendingLen = MAX_SCREEN_TAIL;
    } else {
      const idx = s.pendingCount;
      s.pendingStarts[idx] = start;
      s.pendingEnds[idx] = end;
      s.pendingCount = idx + 1;
      s.pendingLen += spanLen;
      if (s.pendingLen >= MAX_SCREEN_TAIL * 2) {
        trimDetectorWindow(s);
      }
    }
  } else if (type === TOK_NEWLINE) {
    s.carriageReturn = false;
    const idx = s.pendingCount;
    s.pendingStarts[idx] = -1;
    s.pendingEnds[idx] = 0;
    s.pendingCount = idx + 1;
    s.pendingLen += 1;
    if (s.pendingLen >= MAX_SCREEN_TAIL * 2) {
      trimDetectorWindow(s);
    }
  } else if (type === TOK_CR) {
    s.carriageReturn = true;
  } else if (type === TOK_CLEAR) {
    s.screenTail = "";
    s.screenTailStart = 0;
    s.pendingCount = 0;
    s.pendingStart = 0;
    s.pendingHeadOffset = 0;
    s.pendingLen = 0;
    s.carriageReturn = false;
    s.oscNotice = "";
  } else if (type === TOK_ERASE_LINE || (type === TOK_ERASE_LINE_CR && s.carriageReturn)) {
    eraseDetectorLine(s);
  } else if (type === TOK_OSC) {
    const src = s.activeText;
    const payloadLen = end - start;
    let noticeStart = -1;
    if (payloadLen > 2 && src.charCodeAt(start) === 0x39 && src.charCodeAt(start + 1) === 0x3b) {
      noticeStart = start + 2;
    } else if (
      payloadLen > 4 &&
      src.charCodeAt(start) === 0x37 &&
      src.charCodeAt(start + 1) === 0x37 &&
      src.charCodeAt(start + 2) === 0x37 &&
      src.charCodeAt(start + 3) === 0x3b
    ) {
      noticeStart = start + 4;
    }
    if (noticeStart >= 0) {
      s.oscNotice = src.slice(noticeStart, end).trim().slice(0, 48);
    }
  } else if (type === TOK_INCOMPLETE) {
    // A control string should never retain an unbounded amount of output.
    s.partialEscape = end - start <= MAX_SCREEN_TAIL ? s.activeText.slice(start, end) : "";
  }
}

export function createPaneDetector({ isAgentPreset, hasInitialCommand = false }) {
  const scanState = {
    screenTail: "",
    screenTailStart: 0,
    carriageReturn: false,
    partialEscape: "",
    oscNotice: "",
    activeText: "",
    pendingStarts: [],
    pendingEnds: [],
    pendingCount: 0,
    pendingStart: 0,
    pendingHeadOffset: 0,
    pendingLen: 0,
  };
  const flushParts = [];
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

  function onOutput(rawText) {
    if (!rawText) return;
    lastOutputAt = Date.now();
    unsettledOutput = true;
    const s = scanState;
    s.activeText = s.partialEscape ? s.partialEscape + rawText : rawText;
    s.partialEscape = "";
    s.screenTailStart = 0;
    s.pendingCount = 0;
    s.pendingStart = 0;
    s.pendingHeadOffset = 0;
    s.pendingLen = 0;

    scanScreenTokens(s.activeText, onDetectorToken, s);

    if ((s.screenTail.length - s.screenTailStart) + s.pendingLen > MAX_SCREEN_TAIL) {
      trimDetectorWindow(s);
    }
    if (s.screenTailStart > 0) {
      s.screenTail = s.screenTailStart < s.screenTail.length ? s.screenTail.slice(s.screenTailStart) : "";
    }
    if (s.pendingLen > 0) {
      const starts = s.pendingStarts;
      const ends = s.pendingEnds;
      const src = s.activeText;
      let partCount = 0;
      if (s.screenTail.length > 0) {
        flushParts[partCount] = s.screenTail;
        partCount += 1;
      }
      for (let k = s.pendingStart; k < s.pendingCount; k += 1) {
        const st = starts[k];
        if (st < 0) {
          flushParts[partCount] = "\n";
        } else {
          const from = k === s.pendingStart ? st + s.pendingHeadOffset : st;
          flushParts[partCount] = src.slice(from, ends[k]);
        }
        partCount += 1;
      }
      flushParts.length = partCount;
      s.screenTail = flushParts.join("");
    }
    s.activeText = "";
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
    scanState.oscNotice = "";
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
    if (scanState.oscNotice && unsettledOutput) {
      return { state: "blocked", reason: scanState.oscNotice, fgComm };
    }
    const screenTail = scanState.screenTail;
    const hasActiveSpinner = silenceMs < 4000 && SPINNER_RE.test(getLastLines(screenTail, 4));
    let recentLines = null;
    if (!hasActiveSpinner && silenceMs >= 650 && unsettledOutput) {
      recentLines = getRecentNonEmptyLines(screenTail, 5);
      let recentTail = "";
      for (let i = recentLines.length - 1; i >= 0; i -= 1) {
        const line = recentLines[i];
        if (!isTuiFooterOrDivider(line)) {
          recentTail = recentTail ? `${recentTail}\n${line}` : line;
        }
      }
      for (const rule of BLOCKED_PATTERNS) {
        if (rule.re.test(recentTail)) return { state: "blocked", reason: rule.reason, fgComm };
      }
    }

    if (!fgIsShell) {
      if (isAgentPreset && !hadWork && !hasActiveSpinner) {
        return { state: "idle", reason: fgComm || "Ready", fgComm };
      }
      if (!hasActiveSpinner && isAgentPreset && silenceMs >= 1800) {
        if (recentLines === null) recentLines = getRecentNonEmptyLines(screenTail, 5);
        if (hasAgentIdlePrompt(recentLines)) {
          return unsettledOutput
            ? { state: "done", reason: "Ready", fgComm }
            : { state: "idle", reason: fgComm || "Ready", fgComm };
        }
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
    getScreenTail: () => scanState.screenTail,
  };
}
