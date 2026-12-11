"""A reply ceiling that fails *as* the ceiling, naming what it waited for (W2.4).

Several runtime tests wait for a reply under a hard-coded ceiling. Two things have to hold at
every such site, and neither held at all of them:

* **The ceiling must sit above the operation's own cost.** A wall under the program reddens the
  suite on an idle machine as well as a loaded one — that is the defect `587a62d` fixed at one
  site (a 5 s wall on a 7.6 s demo `goals.plan`).
* **When the ceiling runs out, the failure has to *be* the ceiling** — naming what was waited for
  and for how long. It must not surface as the `StopIteration` a `next(...)` fallback raises, the
  `IndexError` from `[...][-1]` on an empty list, or a message-less `assert` on the next line:
  those read as the program producing nothing, which is a different claim from a slow machine.

`reply` is the one definition of the wait. Inline loops that must do work while waiting (draining
a host request, say) keep their loop and use `message` so their wording is the same.
"""
import time

POLL = .02


def message(what, seconds):
    """The wording an expiring ceiling uses, shared by `reply` and by inline loops."""
    return f'{what} did not arrive within {seconds} s'


def expired(what, seconds):
    """The failure an expiring ceiling raises."""
    return AssertionError(message(what, seconds))


def reply(rows, ident, seconds, what=None):
    """The last `response` row for `ident`, or `expired` once the ceiling runs out.

    `rows` is a callable returning the rows read so far, so a caller that appends to a buffer
    between polls sees them.
    """
    limit = time.monotonic() + seconds
    while time.monotonic() < limit:
        found = [r for r in rows() if r.get('id') == ident and r['type'] == 'response']
        if found:
            return found[-1]
        time.sleep(POLL)
    raise expired(what or f'the reply to {ident!r}', seconds)
