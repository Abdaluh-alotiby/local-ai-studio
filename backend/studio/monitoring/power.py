"""Keep Windows from sleeping while generation work is pending, without touching the power plan.

``SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`` tells Windows the system is in use,
so idle sleep is suppressed until the flag is cleared. The display may still turn off. Nothing is
written to the power configuration, and the request disappears if the process exits.

Call these from one long-lived thread: the request belongs to the calling thread.
On other platforms both functions are no-ops.
"""

from __future__ import annotations

import logging
import sys

log = logging.getLogger("studio.power")

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001

_held = False


def _set(flags: int) -> bool:
    if sys.platform != "win32":
        return False
    import ctypes

    return bool(ctypes.windll.kernel32.SetThreadExecutionState(flags))  # type: ignore[attr-defined]


def hold_awake() -> None:
    """Ask Windows not to sleep. Idempotent."""
    global _held
    if _held:
        return
    if _set(ES_CONTINUOUS | ES_SYSTEM_REQUIRED):
        log.info("holding the system awake while jobs run")
    _held = True


def release_awake() -> None:
    """Allow normal sleep again. Idempotent."""
    global _held
    if not _held:
        return
    if _set(ES_CONTINUOUS):
        log.info("queue idle; system may sleep again")
    _held = False


def is_held() -> bool:
    return _held
