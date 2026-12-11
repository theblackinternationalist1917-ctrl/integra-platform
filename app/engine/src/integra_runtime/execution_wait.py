"""One bounded coordinator wait; a timeout never claims the physical call stopped."""
import threading
import time


class Call:
    def __init__(self, target, *, name='integra-assignment'):
        self.error = None
        def run():
            try: target()
            except BaseException as error: self.error = error
        self.thread = threading.Thread(target=run, name=name, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def wait(self, seconds, *, check=None, cancel=None):
        until = None if seconds is None else time.monotonic() + seconds
        while self.thread.is_alive():
            if check: check()
            if cancel and cancel(): return 'cancelled'
            left = None if until is None else until - time.monotonic()
            if left is not None and left <= 0: return 'timeout'
            self.thread.join(.05 if left is None else min(.05, left))
        if self.error: raise self.error
        return 'done'
