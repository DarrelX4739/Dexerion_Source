"""Pure projection of trusted owned Windows EX2 endpoint rows; no native reads."""
from dataclasses import dataclass
from enum import Enum

MAX_PROCESSES = 256
MAX_MEMBER_BYTES = 2**44
MAX_START_LAG_NS = 50_000_000
MAX_CAPTURE_NS = 500_000_000
MAX_IDENTITY_NS = 3_000_000_000


class Hold(ValueError):
    """A bounded rejection reason; never includes raw process inputs."""


class ImageFamily(Enum):
    PINNED_BROWSER = "pinned-browser"
    PINNED_HELPER = "pinned-helper"
    UNVERIFIED_IMAGE = "unverified-image"


class ScopedRole(Enum):
    RENDERER = "renderer"
    GPU_PROCESS = "gpuProcess"
    UTILITY = "utility"


@dataclass(frozen=True)
class Row:
    pid: int
    birth_before: int
    birth_after: int
    active_member_before: bool
    active_member_after: bool
    private_bytes: int
    working_set_bytes: int
    # Derived privately from the same held handle; PINNED_* means pin verified.
    family: ImageFamily
    # Do not populate from basename, live title, UI text or a guessed switch.
    role: ScopedRole | None = None
    role_verified: bool = False


@dataclass(frozen=True)
class Snapshot:
    provider: str
    root_pid: int
    root_birth: int
    admitted: bool  # Bound by trusted native driver to exact job/fixture/assets.
    cpu_right_ns: int
    ram_begin_ns: int
    ram_end_ns: int
    identity_end_ns: int
    pids_before: tuple[int, ...]
    pids_after: tuple[int, ...]
    rows: tuple[Row, ...]
    original_total_bytes: int
    original_process_count: int


def need(ok, reason):
    if not ok:
        raise Hold(reason)


def bounded(v, lower, upper):
    return type(v) is int and lower <= v <= upper


def valid_inventory(values):
    return (
        type(values) is tuple
        and 0 < len(values) <= MAX_PROCESSES
        and all(bounded(x, 1, 2**32 - 1) for x in values)
        and len(set(values)) == len(values)
    )


def add(buckets, name, resident):
    buckets[name]["processCount"] += 1
    buckets[name]["privateWorkingSetBytes"] += resident


def buckets(*names):
    return {name: {"processCount": 0, "privateWorkingSetBytes": 0} for name in names}


def project(s):
    """Emit fixed numeric aggregates. This function cannot authenticate input provenance."""
    need(type(s) is Snapshot and s.admitted is True and type(s.provider) is str and
         s.provider in ("dexerion", "edge", "chrome"), "scope_unverified")
    need(all(bounded(n, 0, 2**63 - 1) for n in (
        s.cpu_right_ns, s.ram_begin_ns, s.ram_end_ns, s.identity_end_ns,
    )) and 0 <= s.ram_begin_ns - s.cpu_right_ns <= MAX_START_LAG_NS and
         0 <= s.ram_end_ns - s.ram_begin_ns <= MAX_CAPTURE_NS and
         0 <= s.identity_end_ns - s.ram_end_ns <= MAX_IDENTITY_NS,
         "sample_bracket_invalid")
    need(valid_inventory(s.pids_before) and valid_inventory(s.pids_after)
         and set(s.pids_before) == set(s.pids_after)
         and type(s.rows) is tuple and len(s.rows) == len(s.pids_before)
         and bounded(s.original_process_count, 1, MAX_PROCESSES)
         and s.original_process_count == len(s.pids_before),
         "inventory_unreconciled")
    need(bounded(s.root_pid, 1, 2**32 - 1) and
         bounded(s.root_birth, 1, 2**64 - 1) and
         s.root_pid in s.pids_before, "root_unverified")

    families = buckets("root", "pinnedImageChildren", "pinnedHelpers", "unverifiedImages")
    roles = buckets("renderer", "gpuProcess", "utility", "unverifiedRole")
    expected, seen = set(s.pids_before), set()
    total = 0
    for r in s.rows:
        need(type(r) is Row and bounded(r.pid, 1, 2**32 - 1)
             and r.pid in expected and r.pid not in seen, "inventory_unreconciled")
        need(bounded(r.birth_before, 1, 2**64 - 1)
             and bounded(r.birth_after, 1, 2**64 - 1)
             and r.birth_before == r.birth_after
             and r.active_member_before is True and r.active_member_after is True,
             "generation_or_membership_changed")
        need(bounded(r.private_bytes, 0, MAX_MEMBER_BYTES)
             and bounded(r.working_set_bytes, r.private_bytes, MAX_MEMBER_BYTES),
             "private_resident_invalid")
        need(type(r.family) is ImageFamily, "image_family_invalid")
        need((r.role is None and r.role_verified is False) or (
            type(r.role) is ScopedRole and r.role_verified is True
            and r.family is ImageFamily.PINNED_BROWSER and r.pid != s.root_pid
        ), "role_evidence_invalid")

        if r.pid == s.root_pid:
            need(r.birth_before == s.root_birth and r.family is ImageFamily.PINNED_BROWSER,
                 "root_unverified")
            name = "root"
        elif r.family is ImageFamily.PINNED_BROWSER:
            name = "pinnedImageChildren"
            add(roles, r.role.value if r.role is not None else "unverifiedRole", r.private_bytes)
        elif r.family is ImageFamily.PINNED_HELPER:
            name = "pinnedHelpers"
        else:
            name = "unverifiedImages"
        add(families, name, r.private_bytes)
        total += r.private_bytes
        seen.add(r.pid)

    need(seen == expected and families["root"]["processCount"] == 1,
         "inventory_unreconciled")
    need(bounded(s.original_total_bytes, 1, MAX_MEMBER_BYTES) and
         total == s.original_total_bytes, "resident_total_unreconciled")

    # Role buckets are a partition of pinnedImageChildren, not extra RAM.
    return {
        "status": "diagnostic_only",
        "provider": s.provider,
        "processCount": s.original_process_count,
        "privateWorkingSetBytes": total,
        "imageFamilies": families,
        "pinnedImageChildRoles": roles,
        "hasUnverifiedImage": families["unverifiedImages"]["processCount"] > 0,
        "hasUnverifiedPinnedChildRole": roles["unverifiedRole"]["processCount"] > 0,
        "gpu": None,
        "power": None,
    }
