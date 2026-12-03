#!/usr/bin/env python3
"""
Zero-dependency POSIX PTY host bridge for Forge NSH.
Communicates with the Node.js Control Plane via line-delimited JSON on stdin/stdout:
  stdin  -> {"t":"i","d":"<base64>"} | {"t":"r","c":120,"r":36} | {"t":"k"}
  stdout -> {"t":"o","d":"<base64>"} | {"t":"fg","pgrp":123,"comm":"claude","shell":false} | {"t":"x","code":0,"sig":null}
"""
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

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
        return ""


def probe_foreground(master_fd: int, child_pid: int) -> tuple[int, str, bool]:
    pgrp = child_pid
    try:
        pgrp = os.tcgetpgrp(master_fd)
    except OSError:
        pass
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

    set_winsize(master_fd, cols, rows)

    def terminate_child(*_args):
        try:
            os.killpg(pid, signal.SIGTERM)
        except OSError:
            try:
                os.kill(pid, signal.SIGTERM)
            except OSError:
                pass

    signal.signal(signal.SIGTERM, terminate_child)
    signal.signal(signal.SIGINT, terminate_child)

    stdin_fd = sys.stdin.fileno()
    os.set_blocking(stdin_fd, False)
    os.set_blocking(master_fd, False)

    stdin_buf = b""
    last_fg = (0, "", True)
    last_probe = 0.0
    child_exited = False
    exit_code = None
    exit_sig = None

    while True:
        now = time.monotonic()
        if not child_exited and now - last_probe >= 0.45:
            last_probe = now
            fg = probe_foreground(master_fd, pid)
            if fg != last_fg:
                last_fg = fg
                emit({"t": "fg", "pgrp": fg[0], "comm": fg[1], "shell": fg[2]})

        rlist = [master_fd]
        if stdin_fd >= 0:
            rlist.append(stdin_fd)
        try:
            readable, _, _ = select.select(rlist, [], [], 0.2)
        except InterruptedError:
            continue

        if master_fd in readable:
            try:
                chunk = os.read(master_fd, 16384)
                if chunk:
                    emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                else:
                    child_exited = True
            except OSError:
                child_exited = True

        if stdin_fd >= 0 and stdin_fd in readable:
            try:
                raw = os.read(stdin_fd, 65536)
                if not raw:
                    terminate_child()
                    stdin_fd = -1
                else:
                    stdin_buf += raw
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        if not line.strip():
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                        except Exception:
                            continue
                        kind = msg.get("t")
                        if kind == "i":
                            data = base64.b64decode(msg.get("d", ""))
                            if data:
                                try:
                                    os.write(master_fd, data)
                                except OSError:
                                    pass
                        elif kind == "r":
                            set_winsize(master_fd, msg.get("c", cols), msg.get("r", rows))
                        elif kind == "k":
                            terminate_child()
            except BlockingIOError:
                pass
            except OSError:
                stdin_fd = -1

        if not child_exited:
            try:
                wpid, status = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    child_exited = True
                    if os.WIFEXITED(status):
                        exit_code = os.WEXITSTATUS(status)
                    elif os.WIFSIGNALED(status):
                        exit_sig = os.WTERMSIG(status)
            except ChildProcessError:
                child_exited = True

        if child_exited:
            # Drain any trailing output from master_fd
            for _ in range(16):
                try:
                    tail = os.read(master_fd, 16384)
                    if not tail:
                        break
                    emit({"t": "o", "d": base64.b64encode(tail).decode("ascii")})
                except OSError:
                    break
            try:
                wpid, status = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    if os.WIFEXITED(status):
                        exit_code = os.WEXITSTATUS(status)
                    elif os.WIFSIGNALED(status):
                        exit_sig = os.WTERMSIG(status)
            except ChildProcessError:
                pass
            emit({"t": "x", "code": exit_code, "sig": exit_sig})
            break

    try:
        os.close(master_fd)
    except OSError:
        pass


if __name__ == "__main__":
    main()
