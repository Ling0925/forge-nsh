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
FG_PROBE_INTERVAL = 0.45
PS_TIMEOUT = 0.15
EXEC_FALLBACK_INTERVAL = 5.0
PS_MAX_OUTPUT = 65536

SHELL_NAMES = {"sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu"}


def has_proc_fs() -> bool:
    return os.path.isdir("/proc/self")


def set_winsize(fd: int, cols: int, rows: int) -> None:
    cols = max(20, min(400, int(cols)))
    rows = max(8, min(160, int(rows)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def resolve_foreground_pgrp(master_fd: int, child_pid: int) -> int:
    pgrp = child_pid
    try:
        pgrp = os.tcgetpgrp(master_fd) or child_pid
    except OSError:
        pass
    return pgrp if pgrp > 0 else child_pid


def format_foreground(pgrp: int, child_pid: int, comm: str) -> tuple[int, str, bool]:
    # Strip leading login-shell dash
    base = comm.lstrip("-").lower()
    is_shell = base in SHELL_NAMES and pgrp == child_pid
    return pgrp, comm, is_shell


def read_proc_comm(pid: int) -> str:
    if pid <= 0:
        return ""
    try:
        with open(f"/proc/{pid}/comm", "r", encoding="utf-8", errors="ignore") as f:
            return f.read().strip()
    except OSError:
        return ""


def probe_foreground_proc(master_fd: int, child_pid: int) -> tuple[int, str, bool]:
    pgrp = resolve_foreground_pgrp(master_fd, child_pid)
    comm = read_proc_comm(pgrp)
    if not comm and pgrp != child_pid:
        comm = read_proc_comm(child_pid)
    return format_foreground(pgrp, child_pid, comm)


def parse_ps_comm(output: str, pgrp: int, child_pid: int) -> str:
    names: dict[int, str] = {}
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) < 2:
            continue
        try:
            row_pid = int(parts[0])
        except ValueError:
            continue
        comm = os.path.basename(parts[1].strip())
        if comm:
            names[row_pid] = comm
    return names.get(pgrp) or names.get(child_pid) or ""


class AsyncPsProbe:
    """Non-blocking `ps` probe driven by the main select.select loop."""

    def __init__(self, proc: subprocess.Popen, pgrp: int, child_pid: int, deadline: float) -> None:
        self.proc: subprocess.Popen | None = proc
        self.fd: int = proc.stdout.fileno() if proc.stdout is not None else -1
        self.pgrp = pgrp
        self.child_pid = child_pid
        self.deadline = deadline
        self.buf = bytearray()
        self.eof = self.fd < 0

    @classmethod
    def start(cls, pgrp: int, child_pid: int, now: float) -> "AsyncPsProbe | None":
        pids = [str(pgrp)] if pgrp == child_pid else [str(pgrp), str(child_pid)]
        try:
            proc = subprocess.Popen(
                ["ps", "-o", "pid=,comm=", "-p", ",".join(pids)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
        except OSError:
            return None
        if proc.stdout is not None:
            try:
                os.set_blocking(proc.stdout.fileno(), False)
            except OSError:
                pass
        return cls(proc, pgrp, child_pid, now + PS_TIMEOUT)

    def _close_stdout(self) -> None:
        self.fd = -1
        if self.proc is not None and self.proc.stdout is not None:
            try:
                self.proc.stdout.close()
            except OSError:
                pass

    def read_available(self) -> None:
        while self.fd >= 0:
            try:
                chunk = os.read(self.fd, 4096)
            except (BlockingIOError, InterruptedError):
                return
            except OSError:
                chunk = b""
            if chunk:
                remaining = PS_MAX_OUTPUT - len(self.buf)
                if remaining > 0:
                    self.buf.extend(chunk[:remaining])
            else:
                self.eof = True
                self._close_stdout()
                return

    def poll_complete(self, now: float) -> tuple[bool, int | None]:
        """Return (done, returncode). returncode is None on timeout/cancel."""
        if self.proc is None:
            return True, None
        if self.eof:
            rc = self.proc.poll()
            if rc is not None:
                self.proc = None
                return True, rc
        if now >= self.deadline:
            self.close()
            return True, None
        return False, None

    def output_text(self) -> str:
        return self.buf.decode("utf-8", errors="replace")

    def close(self) -> None:
        proc = self.proc
        self.proc = None
        self.fd = -1
        self.eof = True
        if proc is None:
            return
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass
        if proc.poll() is None:
            try:
                proc.kill()
            except OSError:
                pass
        try:
            proc.wait()
        except OSError:
            pass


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
    ps_probe: AsyncPsProbe | None = None

    def cancel_ps_probe() -> None:
        nonlocal ps_probe
        if ps_probe is not None:
            ps_probe.close()
            ps_probe = None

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

        use_proc = has_proc_fs()
        stdin_buf = bytearray()
        pending = deque()
        pending_bytes = 0
        last_fg = (pid, "", True)
        last_probe = 0.0
        last_comm_probe_at = 0.0
        output_since_probe = False
        master_open = True
        deadline = None
        escalated = False

        def start_ps_probe(pgrp: int, now_ts: float) -> None:
            nonlocal ps_probe, last_comm_probe_at, output_since_probe
            cancel_ps_probe()
            last_comm_probe_at = now_ts
            output_since_probe = False
            ps_probe = AsyncPsProbe.start(pgrp, pid, now_ts)

        def check_ps_probe(now_ts: float) -> None:
            nonlocal ps_probe, last_fg, last_comm_probe_at
            if ps_probe is None:
                return
            done, rc = ps_probe.poll_complete(now_ts)
            if not done:
                return
            probe = ps_probe
            ps_probe = None
            last_comm_probe_at = now_ts
            if not master_open or deadline is not None:
                return
            current_pgrp = resolve_foreground_pgrp(master_fd, pid)
            if current_pgrp != probe.pgrp:
                start_ps_probe(current_pgrp, now_ts)
                return
            if rc == 0:
                comm = parse_ps_comm(probe.output_text(), probe.pgrp, pid)
                fg = format_foreground(probe.pgrp, pid, comm)
                if fg != last_fg:
                    last_fg = fg
                    emit({"t": "fg", "pgrp": fg[0], "comm": fg[1], "shell": fg[2]})

        while True:
            now = time.monotonic()
            if stop_requested and deadline is None:
                cancel_ps_probe()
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
                cancel_ps_probe()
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

            if ps_probe is not None:
                check_ps_probe(now)

            if master_open and deadline is None and now - last_probe >= FG_PROBE_INTERVAL:
                last_probe = now
                if use_proc:
                    fg = probe_foreground_proc(master_fd, pid)
                    if fg != last_fg:
                        last_fg = fg
                        emit({"t": "fg", "pgrp": fg[0], "comm": fg[1], "shell": fg[2]})
                else:
                    pgrp = resolve_foreground_pgrp(master_fd, pid)
                    if ps_probe is not None:
                        if pgrp != ps_probe.pgrp:
                            start_ps_probe(pgrp, now)
                    else:
                        needs_probe = (
                            pgrp != last_fg[0]
                            or not last_fg[1]
                            or (output_since_probe and now - last_comm_probe_at >= EXEC_FALLBACK_INTERVAL)
                        )
                        if needs_probe:
                            start_ps_probe(pgrp, now)

            rlist = [master_fd] if master_open else []
            if stdin_fd >= 0 and (pending_bytes < INPUT_HIGH_WATER or not master_open):
                rlist.append(stdin_fd)
            if ps_probe is not None and ps_probe.fd >= 0:
                rlist.append(ps_probe.fd)
            writable_fds = [master_fd] if master_open and pending else []
            select_timeout = 0.05 if deadline else 0.2
            if ps_probe is not None:
                remaining = max(0.0, ps_probe.deadline - time.monotonic())
                select_timeout = min(select_timeout, remaining, 0.01) if ps_probe.eof else min(select_timeout, remaining)
            try:
                readable, writable, _ = select.select(rlist, writable_fds, [], select_timeout)
            except InterruptedError:
                continue

            if ps_probe is not None and ps_probe.fd >= 0 and ps_probe.fd in readable:
                ps_probe.read_available()
                check_ps_probe(time.monotonic())

            if master_fd in readable:
                try:
                    chunk = os.read(master_fd, 16384)
                    if chunk:
                        output_since_probe = True
                        emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
                    else:
                        master_open = False
                        cancel_ps_probe()
                except BlockingIOError:
                    pass
                except OSError:
                    master_open = False
                    cancel_ps_probe()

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
                    cancel_ps_probe()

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
        cancel_ps_probe()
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
