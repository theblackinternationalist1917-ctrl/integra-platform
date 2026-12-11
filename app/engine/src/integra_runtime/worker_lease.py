"""One engine may own a cached worker registry; the kernel releases ownership on exit."""
import os


def claim(root):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(root / '.owner.lock', os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        if os.name == 'nt':
            import msvcrt
            if os.fstat(fd).st_size == 0: os.write(fd, b'\0')
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return os.fdopen(fd, 'r+b')
    except BaseException:
        os.close(fd)
        raise
