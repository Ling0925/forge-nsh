#!/usr/bin/env python3
"""
Zero-dependency POSIX PTY host bridge for Forge NSH.
Communicates with the Node.js Control Plane via line-delimited JSON on stdin/stdout:
  stdin  -> {"t":"i","d":"<base64>"} | {"t":"r","c":120,"r":36} | {"t":"k"}
  stdout -> {"t":"o","d":"<base64>"} | {"t":"fg","pgrp":123,"comm":"claude","shell":false} | {"t":"x","code":0,"sig":null}
"""
import base64
from collections import deque
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time

STOP_GRACE = 1.5
INPUT_HIGH_WATER = 4 * 1024 * 1024

SHELL_NAMES = {"sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu"}


def set_winsize(fd: int, cols: int, rows: int) -> None:
    cols = max(20, min(400, int(cols)))
    rows = max(8, min(160, int(rows)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def read_comm(pid: int) -> str:
    try:
        with open(f"/proc/{pid}/comm", "r", encoding="utf-8", errors="ignore") as f:
            return f.read().strip()
    except OSError:
        if pid <= 0 or os.path.isdir("/proc/self"):
            return ""
        try:
            result = subprocess.run(
                ["ps", "-o", "comm=", "-p", str(pid)],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=0.15, text=True, errors="replace", check=False,
            )
            return os.path.basename(result.stdout.strip()) if result.returncode == 0 else ""
        except (OSError, subprocess.TimeoutExpired):
            return ""


def probe_foreground(master_fd: int, child_pid: int) -> tuple[int, str, bool]:
    pgrp = child_pid
    try:
        pgrp = os.tcgetpgrp(master_fd) or child_pid
    except OSError:
        pass
    if pgrp <= 0:
        pgrp = child_pid
    comm = read_comm(pgrp) or read_comm(child_pid)
    # Strip leading login-shell dash
    base = comm.lstrip("-").lower()
    is_shell = base in SHELL_NAMES and pgrp == child_pid
    return pgrp, comm, is_shell


def emit(obj: dict) -> None:
    try:
        sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        sys.exit(0)


def main() -> None:
    if len(sys.argv) < 2:
        sys.stderr.write("usage: pty_bridge.py <json-config>\n")
        sys.exit(2)

    cfg = json.loads(sys.argv[1])
    argv = cfg.get("argv") or [os.environ.get("SHELL") or "/bin/bash"]
    cwd = cfg.get("cwd") or os.getcwd()
    cols = int(cfg.get("cols") or 120)
    rows = int(cfg.get("rows") or 36)
    extra_env = cfg.get("env") or {}

    stop_requested = False

    def request_stop(*_args):
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    pid, master_fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(cwd)
        except OSError:
            pass
        env = os.environ.copy()
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        env["LANG"] = env.get("LANG") or "en_US.UTF-8"
        for k, v in extra_env.items():
            if isinstance(k, str) and isinstance(v, str):
                env[k] = v
        try:
            os.execvpe(argv[0], argv, env)
        except OSError as exc:
            sys.stderr.write(f"exec failed: {exc}\n")
            os._exit(127)

    groups = set()
    status = None

    def signal_groups(sig):
        for group in tuple(groups):
            try:
                os.killpg(group, sig)
            except ProcessLookupError:
                groups.discard(group)
        if status is None:
            # The child may not have entered its new session when shutdown starts.
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass

    def capture_groups():
        groups.add(pid)
        try:
            fg = os.tcgetpgrp(master_fd)
            if fg > 0:
                groups.add(fg)
        except OSError:
            pass

    try:
        emit({"t": "ready", "pid": pid})
        set_winsize(master_fd, cols, rows)
        stdin_fd = sys.stdin.fileno()
        os.set_blocking(stdin_fd, False)
        os.set_blocking(master_fd, False)

        stdin_buf = bytearray()
        pending = deque()
        pending_bytes = 0
        last_fg = (pid, "", True)
        last_probe = 0.0
        master_open = True
        deadline = None
        escalated = False

        while True:
            now = time.monotonic()
            if stop_requested and deadline is None:
                capture_groups()
                signal_groups(signal.SIGTERM)
                deadline = now + STOP_GRACE
                stdin_fd = -1
                pending.clear()
                pending_bytes = 0
            if deadline is not None and now >= deadline and not escalated:
                if status is None:
                    capture_groups()
                signal_groups(signal.SIGKILL)
                groups.clear()
                escalated = True

            if status is None:
                waited, child_status = os.waitpid(pid, os.WNOHANG)
                if waited == pid:
                    status = child_status

            if status is not None:
                # Drain bytes queued at process exit before publishing its real wait status.
                for _ in range(32):
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            break
                        emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                    except OSError:
                        break
                if deadline is not None and groups and now < deadline:
                    signal_groups(0)
                    if groups:
                        time.sleep(0.05)
                        continue
                emit({
                    "t": "x",
                    "code": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
                    "sig": os.WTERMSIG(status) if os.WIFSIGNALED(status) else None,
                })
                break

            if master_open and deadline is None and now - last_probe >= 0.45:
                last_probe = now
                fg = probe_foreground(master_fd, pid)
                if fg != last_fg:
                    last_fg = fg
                    emit({"t": "fg", "pgrp": fg[0], "comm": fg[1], "shell": fg[2]})

            rlist = [master_fd] if master_open else []
            if stdin_fd >= 0 and (pending_bytes < INPUT_HIGH_WATER or not master_open):
                rlist.append(stdin_fd)
            writable_fds = [master_fd] if master_open and pending else []
            try:
                readable, writable, _ = select.select(rlist, writable_fds, [], 0.05 if deadline else 0.2)
            except InterruptedError:
                continue

            if master_fd in readable:
                try:
                    chunk = os.read(master_fd, 16384)
                    if chunk:
                        emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                    else:
                        master_open = False
                except BlockingIOError:
                    pass
                except OSError:
                    master_open = False

            if master_open and master_fd in writable:
                try:
                    written = os.write(master_fd, pending[0])
                    pending_bytes -= written
                    if written == len(pending[0]):
                        pending.popleft()
                    else:
                        pending[0] = pending[0][written:]
                except (BlockingIOError, InterruptedError):
                    pass
                except OSError:
                    master_open = False

            if stdin_fd >= 0 and stdin_fd in readable:
                try:
                    raw = os.read(stdin_fd, 65536)
                except (BlockingIOError, InterruptedError):
                    continue
                except OSError:
                    raw = b""
                if not raw:
                    request_stop()
                    continue
                stdin_buf.extend(raw)
                start = 0
                while (end := stdin_buf.find(b"\n", start)) >= 0:
                    try:
                        msg = json.loads(stdin_buf[start:end])
                        start = end + 1
                        kind = msg.get("t")
                        if kind == "i" and master_open:
                            data = base64.b64decode(msg.get("d", ""), validate=True)
                            if data:
                                pending.append(memoryview(data))
                                pending_bytes += len(data)
                        elif kind == "r":
                            set_winsize(master_fd, msg.get("c", cols), msg.get("r", rows))
                        elif kind == "k":
                            request_stop()
                    except (AttributeError, ValueError, TypeError):
                        start = end + 1
                del stdin_buf[:start]
    finally:
        # A broken control/output pipe or bridge exception must not orphan the PTY.
        if status is None:
            capture_groups()
            signal_groups(signal.SIGKILL)
            os.waitpid(pid, 0)
        elif groups:
            signal_groups(signal.SIGKILL)
        os.close(master_fd)


if __name__ == "__main__":
    main()
