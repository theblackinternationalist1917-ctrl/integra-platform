"""Serialize ledger admissions across engine processes; kernel locks release on a crash."""
from contextlib import contextmanager
import os
import threading

_THREAD = threading.Lock()


@contextmanager
def locked(root):
    with _THREAD:
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(root / '.ledger.lock', os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        try:
            if os.name == 'nt':
                import msvcrt
                # msvcrt locks a byte range, so the file needs a byte to lock. Two engines racing to
                # create it both see size 0, and the loser's write lands inside the winner's locked
                # byte: Windows refuses that with EACCES, which is a lost race, not a failure — the
                # lock below is what actually serializes them.
                if os.fstat(fd).st_size == 0:
                    try:
                        os.write(fd, b'\0')
                    except PermissionError:
                        pass
                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)
