#!/usr/bin/env python3
"""Minimal PTY bridge for headless interactive CLI OAuth flows (agy / codex).

Allocates a wide (512-column) pseudo-terminal so OAuth URLs never wrap across
lines, relays PTY output to stdout and stdin to the PTY master, and cleans up
the child process group cleanly on SIGTERM/SIGINT.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_winsize(fd: int, rows: int, cols: int) -> None:
    try:
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("usage: pty-runner.py <command> [args...]\n")
        return 2

    cmd = sys.argv[1:]
    pid, master_fd = pty.fork()
    if pid == 0:
        try:
            os.execvp(cmd[0], cmd)
        except Exception as exc:
            sys.stderr.write(f"exec failed: {exc}\n")
            os._exit(127)

    set_winsize(master_fd, 40, 512)

    terminating = False

    def handle_signal(signum: int, _frame: object) -> None:
        nonlocal terminating
        terminating = True
        try:
            os.killpg(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except OSError:
            try:
                os.kill(pid, signal.SIGTERM)
            except OSError:
                pass

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    stdin_open = True

    try:
        while True:
            rlist = [master_fd]
            if stdin_open:
                rlist.append(stdin_fd)
            try:
                ready, _, _ = select.select(rlist, [], [], 0.25)
            except InterruptedError:
                if terminating:
                    break
                continue

            if master_fd in ready:
                try:
                    data = os.read(master_fd, 4096)
                except OSError:
                    break
                if not data:
                    break
                os.write(stdout_fd, data)

            if stdin_open and stdin_fd in ready:
                try:
                    incoming = os.read(stdin_fd, 4096)
                except OSError:
                    stdin_open = False
                    incoming = b""
                if not incoming:
                    stdin_open = False
                else:
                    try:
                        os.write(master_fd, incoming)
                    except OSError:
                        break

            # Non-blocking check if child has exited
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                if os.WIFEXITED(status):
                    return os.WEXITSTATUS(status)
                if os.WIFSIGNALED(status):
                    return 128 + os.WTERMSIG(status)
                return 0
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == 0:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except OSError:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass
                os.waitpid(pid, 0)
        except ChildProcessError:
            pass

    return 0


if __name__ == "__main__":
    sys.exit(main())
