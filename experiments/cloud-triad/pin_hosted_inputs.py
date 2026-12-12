"""Pin real image binaries; never download browser installers or infer a brand."""
from pathlib import Path
import hashlib, json, os, re, subprocess
from score import LANE
def file_sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()
def vendor(role, path, package):
    if not path.is_file() or path.is_symlink():
        raise RuntimeError(f"{role}: image binary missing or indirect")
    owner=subprocess.check_output(["dpkg-query","-S",str(path)],text=True).strip()
    if owner != package+": "+str(path):
        raise RuntimeError(f"{role}: wrong installed Debian package")
    raw=subprocess.check_output(["dpkg-query","-W","-f=${Version}",package],text=True).strip()
    m=re.fullmatch(r"([0-9]+(?:\.[0-9]+){2,3})-[0-9A-Za-z.+~]+",raw)
    if not m:
        raise RuntimeError(f"{role}: unexpected version format")
    return {"path":str(path),"sha256":file_sha(path),"version":m[1],
            "provenance":f"approved Ubuntu hosted image, installed package {package} {raw}"}
exe=Path(os.environ["BENCHMARK_DX_EXE"])
archive=exe.parent/"resources/app.asar"
manifest={"lane":LANE,"source":os.environ["BENCHMARK_TREE"],"display":os.environ["DISPLAY"],
          "cgroup_parent":os.environ["BENCHMARK_CGROUP_PARENT"],"binaries":{
             "dexerion":{"path":str(exe),"sha256":file_sha(exe),"app_asar":str(archive),"app_asar_sha256":file_sha(archive),
                         "version":os.environ["BENCHMARK_VERSION"],"provenance":"built from exact pinned beta tree, publish never"},
             "edge":vendor("edge",Path("/opt/microsoft/msedge/msedge"),"microsoft-edge-stable"),
             "chrome":vendor("chrome",Path("/opt/google/chrome/chrome"),"google-chrome-stable")}}
(Path(os.environ["BENCHMARK_OUT"])/"manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
