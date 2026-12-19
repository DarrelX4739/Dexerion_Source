#!/usr/bin/env python3
"""Read-only archive proof for the exact Linux Setup R1 diagnostic."""
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import stat
import sys
import tarfile  # Self-test creation only; never used for extraction.

BLOCK = 512
CHUNK = 1 << 16
GIB = 1 << 30
MAX_MEMBER = GIB
MAX_ARCHIVE = 2 * GIB
MAX_ENTRIES = 512
ZERO = bytes(BLOCK)
APP = "runtime/resources/app/"
VIEW = APP + "view.js"
IMAGE = "Dexerion.AppImage"
SUM = "SHA256SUMS"
BINARY = "runtime/dexerion-setup"
APP_FILES = set(("package.json main.cjs preload.cjs install.cjs index.html "
                 "style.css view.js logo.png setup-progress.css dexi-run-right.png").split())
PARENT_APP = {
    "package.json": (".github/packaging/linux-installer/package.json", "b2b997ec59d682357742bfbee53c0f5b05a1921b9996a86e57dd811faeecac0b"),
    "main.cjs": (".github/packaging/linux-installer/main.cjs", "35e6b8c08bae0d55707afa5acae45b6eb23d5b7ab54ed1d075533205803cd4af"),
    "preload.cjs": (".github/packaging/linux-installer/preload.cjs", "f9d92dbcb9626f0a9e7df9ea18ec167e8713042fe8687dd39de844bec00cb3ba"),
    "install.cjs": (".github/packaging/linux-installer/install.cjs", "2a1cfc943b116c7302a085b1df4c132b45546a261e847ad0d5a042883160e0b9"),
    "index.html": (".github/packaging/linux-installer/index.html", "ffdffe68dc1ae3ae0e49f85b54286f73b2a4252bb15668bcc991db4fa74d2032"),
    "style.css": (".github/packaging/linux-installer/style.css", "53b48e2482873096a349594af42e62125b1c9991993f4992dfc330d34e5f417d"),
    "logo.png": ("code/code/assets/logo.png", "86e19b4f7b21afb145b43264ad222a08b2a8a8633b4c9aae41cb8b9c75691b8c"),
    "setup-progress.css": ("code/code/assets/setup-progress.css", "bb87604cd0d2568cc729a8b8ed90d8ae6d3edf3ef79f57530e134c2b544d2894"),
    "dexi-run-right.png": ("code/code/assets/dexi-run-right.png", "747aaadd9009dbcf05c954a735f0eaad0d678d758f03f0cfede93237983db124"),
}
RUNTIME = re.compile(r"(?:dexerion-bin|chrome(?:[-_][\w.-]+)?|icudtl\.dat|.*\.so(?:\.[\d.]+)?|.*\.bin|.*\.pak|vk_swiftshader_icd\.json|LICENSE(?:S\.chromium\.html)?(?:\.electron\.txt)?|locales)\Z", re.ASCII)
OLD_VIEW = "cf451cd109b3cd46e410657dde3db4bf74c7bb1bc4860a949e3f8afc19fd508c"
NEW_VIEW = "68a0360dba9d23cfaeb08e59d1847bc4190d7119f58f6d1250b26009b14af439"
STUB_BLOB_HASH = "59edca898aa26d59ccf1d2ad87436b9ba59fc78f"

def need(ok, gate):
    if not ok:
        raise ValueError(gate)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def file_open(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    fp = os.fdopen(fd, "rb")
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= MAX_ARCHIVE, "input kind")
    except Exception:
        fp.close()
        raise
    return fp

def file_hash(path):
    with file_open(path) as stream:
        h = hashlib.sha256()
        while True:
            data = stream.read(CHUNK)
            if not data:
                return h.hexdigest()
            h.update(data)

def shell_prefix(stub):
    # The pinned shell stub is ASCII, so rstrip is the builder's trimEnd here.
    code = stub.decode("ascii").rstrip()
    need(code.count("__ARCHIVE_LINE__") == 1, "stub marker")
    return (code.replace("__ARCHIVE_LINE__", str(code.count("\n") + 2)) + "\n").encode("ascii")

def octal(value):
    value = value.strip(b"\0 ")
    need(not value or all(48 <= n <= 55 for n in value), "tar number")
    return int(value or b"0", 8)

def archive_name(raw, kind):
    a, sep, after = raw.partition(b"\0")
    need(not sep or not any(after), "tar filename padding")
    s = a.decode("ascii")
    if s in (".", "./") and kind == b"5":
        return "."
    if s.startswith("./"):
        s = s[2:]
    if kind == b"5" and s.endswith("/"):
        s = s[:-1]
    need(s and all(re.fullmatch(r"[A-Za-z0-9_+.-]+", c) and c not in (".", "..")
                   for c in s.split("/")), "tar path")
    return s

def readexact(stream, n):
    data = stream.read(n)
    need(len(data) == n, "truncated archive")
    return data

def archive_map(raw, prefix):
    need(readexact(raw, len(prefix)) == prefix, "wrapper prefix")
    members, declared, seen, sum_bytes = {}, 0, 0, None
    with gzip.GzipFile(fileobj=raw, mode="rb") as stream:
        while True:
            h = readexact(stream, BLOCK)
            if h == ZERO:
                need(readexact(stream, BLOCK) == ZERO, "tar end")
                padding = stream.read(10241)
                need(len(padding) <= 10240 and len(padding) % BLOCK == 0 and not any(padding), "tar tail")
                break
            seen += 1
            need(seen <= MAX_ENTRIES, "member cap")
            need(h[257:265] in (b"ustar  \0", b"ustar\00000"), "tar format")
            # Standard prefix extensions are not needed by this pinned bundle.
            # GNU uses this part for optional atime/ctime fields; builder does not.
            need(not any(h[345:500]), "tar extended metadata")
            need(octal(h[148:156]) == sum(h[:148]) + 256 + sum(h[156:]), "tar checksum")
            need(all(octal(h[a:b]) == 0 for a, b in ((108,116),(116,124),(136,148))), "tar owner or date")
            kind = h[156:157]
            need(kind in (b"0", b"\0", b"5") and not any(h[157:257]), "tar member type")
            name = archive_name(h[:100], kind)
            need(name not in members, "duplicate member")
            mode, size = octal(h[100:108]), octal(h[124:136])
            need(mode <= 0o777 and size <= MAX_MEMBER, "member bounds")
            if kind == b"5":
                need(size == 0, "directory size")
                members[name] = ("d", mode, 0, "")
                continue
            declared += size
            need(declared <= MAX_ARCHIVE, "unpacked byte cap")
            d = hashlib.sha256()
            if name == SUM:
                need(0 < size <= 256, "checksum list bound")
                sum_bytes = readexact(stream, size)
                d.update(sum_bytes)
            else:
                remaining = size
                while remaining:
                    data = readexact(stream, min(CHUNK, remaining))
                    d.update(data)
                    remaining -= len(data)
            need(not any(readexact(stream, -size % BLOCK)), "tar padding")
            members[name] = ("f", mode, size, d.hexdigest())
    return members, sum_bytes

def files(members):
    return {n for n, v in members.items() if v[0] == "f"}

def real_directory(p):
    need(stat.S_ISDIR(p.lstat().st_mode) and p.resolve(strict=True) == p.absolute(), "directory identity")
    return p

def source_hashes(root):
    real_directory(root)
    result = {}
    for name, (rel, locked_sha) in PARENT_APP.items():
        p = root / rel
        need(p.resolve(strict=True) == p.absolute(), "parent source path")
        observed = file_hash(p)
        need(observed == locked_sha, "parent source digest")
        result[APP + name] = observed
    return result

def directory_set(paths):
    result = {"."}
    for name in paths:
        atoms = name.split("/")
        result.update("/".join(atoms[:i]) for i in range(1, len(atoms)))
    return result

def runtime_hashes(root):
    real_directory(root)
    out = {}
    for child in root.iterdir():
        if child.name == "chrome-sandbox" or not RUNTIME.fullmatch(child.name):
            continue
        mode = child.lstat().st_mode
        if child.name == "locales":
            need(stat.S_ISDIR(mode), "runtime locales kind")
            for p in child.rglob("*"):
                mode = p.lstat().st_mode
                if stat.S_ISDIR(mode):
                    continue
                need(stat.S_ISREG(mode), "runtime locales member kind")
                out["runtime/" + p.relative_to(root).as_posix()] = file_hash(p)
        else:
            need(stat.S_ISREG(mode), "runtime member kind")
            name = "dexerion-setup" if child.name == "dexerion-bin" else child.name
            out["runtime/" + name] = file_hash(child)
    need(BINARY in out and len(out) <= MAX_ENTRIES, "runtime inventory")
    return out

def compare(before, after, runtime, image_hash, parent_files, old_view=OLD_VIEW, new_view=NEW_VIEW):
    a, aa = before
    b, bb = after
    expected = {IMAGE, SUM} | set(runtime) | {APP + n for n in APP_FILES}
    need(files(a) == files(b) == expected, "archive file inventory")
    need(set(a) == set(b), "archive member inventory")
    need({n for n in a if a[n] != b[n]} == {VIEW}, "archive unrelated member differs")
    directories = {n for n, v in a.items() if v[0] == "d"}
    need(directories == directory_set(expected), "archive directory inventory")
    need(set(parent_files) == {APP + n for n in PARENT_APP} and
         all(a[n][3] == b[n][3] == d for n, d in parent_files.items()), "archive parent source proof")
    need(a[VIEW][1] == b[VIEW][1] and a[VIEW][3] == old_view and b[VIEW][3] == new_view, "renderer proof")
    need(a[IMAGE][1] == 0o755 and a[IMAGE][3] == image_hash and bool(a[BINARY][1] & 0o111), "payload or executable proof")
    need(aa == bb == (image_hash + "  " + IMAGE + "\n").encode("ascii"), "checksum list proof")
    need(all(a[n][3] == d for n, d in runtime.items()), "runtime file proof")

def self_test():
    prefix = b"not-executed\n"
    setup = {APP + n: n.encode() for n in APP_FILES}
    runtime = b"inert runtime"
    image = b"inert image"
    h = sha(image)
    base = {**setup, IMAGE: image, SUM: (h + "  " + IMAGE + "\n").encode(), BINARY: runtime}
    changed = {**base, VIEW: b"new local renderer"}
    stub_hash, new_hash = sha(base[VIEW]), sha(changed[VIEW])
    captured = {BINARY: sha(runtime)}
    source = {APP + n: sha(setup[APP + n]) for n in PARENT_APP}

    def pack(data, extra=None, omit_dir=None):
        memory = io.BytesIO()
        memory.write(prefix)
        with gzip.GzipFile(fileobj=memory, mode="wb", mtime=0) as packed:
            with tarfile.open(fileobj=packed, mode="w|", format=tarfile.GNU_FORMAT) as tar:
                for n in sorted(directory_set(data)):
                    if n != omit_dir:
                        t = tarfile.TarInfo(n if n == "." else "./" + n)
                        t.type, t.mode = tarfile.DIRTYPE, 0o755
                        tar.addfile(t)
                for n, v in data.items():
                    t = tarfile.TarInfo("./" + n)
                    t.size = len(v)
                    t.mode = 0o755 if n in (BINARY, IMAGE) else 0o644
                    tar.addfile(t, io.BytesIO(v))
                if extra:
                    tar.addfile(extra)
        memory.seek(0)
        return memory

    prior = archive_map(pack(base), prefix)
    def probe(data, extra=None, current=captured, image_hash=h, old=prior, omit_dir=None):
        compare(old, archive_map(pack(data, extra, omit_dir=omit_dir), prefix),
                current, image_hash, source, stub_hash, new_hash)

    def refuse(call, gate):
        try:
            call()
        except ValueError as e:
            need(str(e) == gate, "self-test wrong rejection")
        else:
            raise ValueError("self-test accepted negative case")

    probe(changed)
    refuse(lambda: probe({**changed, APP + "style.css": b"different"}), "archive unrelated member differs")
    refuse(lambda: probe(base), "archive unrelated member differs")
    refuse(lambda: probe({**changed, VIEW: b"wrong renderer"}), "renderer proof")
    refuse(lambda: probe(changed, image_hash=sha(b"wrong shared input")), "payload or executable proof")
    refuse(lambda: probe(changed, current={BINARY: sha(b"wrong runtime")}), "runtime file proof")
    refuse(lambda: probe({**changed, "test-installer-journey.cjs": b"inert"}), "archive file inventory")
    foreign = APP + "index.html"
    wrong_parent = archive_map(pack({**base, foreign: b"foreign common bytes"}), prefix)
    refuse(lambda: probe({**changed, foreign: b"foreign common bytes"}, old=wrong_parent), "archive parent source proof")
    missing_parent = archive_map(pack(base, omit_dir="runtime/resources"), prefix)
    refuse(lambda: probe(changed, old=missing_parent, omit_dir="runtime/resources"), "archive directory inventory")
    refuse(lambda: probe(changed, tarfile.TarInfo("./" + VIEW)), "duplicate member")
    refuse(lambda: probe(changed, tarfile.TarInfo("./../inert")), "tar path")
    link = tarfile.TarInfo("./inert")
    link.type, link.linkname = tarfile.SYMTYPE, "unused"
    refuse(lambda: probe(changed, link), "tar member type")
    refuse(lambda: archive_map(pack(changed), b"incorrect header"), "wrapper prefix")
    print("PASS archive verifier self-test (13 controls; in-memory fixtures only)")

def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    need(len(sys.argv) == 7, "verify arguments")
    exact, baseline, candidate, image, runtime, parent_root = map(Path, sys.argv[1:])
    with file_open(exact) as f:
        stub = f.read(65537)
    need(len(stub) <= 65536 and
         hashlib.sha1(("blob " + str(len(stub)) + "\0").encode() + stub).hexdigest() == STUB_BLOB_HASH,
         "pinned extractor")
    prefix = shell_prefix(stub)
    with file_open(baseline) as f:
        before = archive_map(f, prefix)
    with file_open(candidate) as f:
        after = archive_map(f, prefix)
    digest = file_hash(image)
    inventory = runtime_hashes(runtime)
    compare(before, after, inventory, digest, source_hashes(parent_root))
    print("PASS archive renderer-only (no execution; no extraction)")
    print("Shared AppImage SHA-256:", digest)
    print("Shared Setup runtime binary SHA-256:", inventory[BINARY])
    print("Baseline Setup SHA-256:", file_hash(baseline))
    print("Candidate Setup SHA-256:", file_hash(candidate))
    print("Candidate renderer SHA-256:", NEW_VIEW)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("HOLD archive identity, bounds or provenance check failed", file=sys.stderr)
        sys.exit(1)
