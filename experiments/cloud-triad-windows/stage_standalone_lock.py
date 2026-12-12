"""Create an exact-asset lock for an already reviewed disposable Windows stage."""
import argparse
import hashlib
import json
from pathlib import Path
import os

import run_standalone_lab as lab


def make_lock(root,build):
    lab.need(os.name=="nt" and lab.fixed_drive(root))
    lab.need(root.resolve(strict=True)==root)
    lab.unlinked(root,directory=True)
    base=root/"assets"
    lab.unlinked(base,directory=True)
    lab.need({p.name for p in base.iterdir()}==set(lab.ROLE_PATHS))
    source,tree,*_=lab.DEXERION_REVIEWS[build]
    lock={"format":lab.FORMAT,"source":source,"sourceTree":tree,
          "assets":{role:lab.tree_manifest(base/role) for role in lab.ROLE_PATHS}}
    data=json.dumps(lock,sort_keys=True,ensure_ascii=True,separators=(",",":")).encode("ascii")
    digest=hashlib.sha256(data).hexdigest()
    lab.decode_lock(data,digest)
    with (root/"asset-lock.json").open("xb") as out:
        out.write(data)
    return digest


def main():
    p=lab.Parser(description=__doc__,allow_abbrev=False)
    p.add_argument("--lab-root",required=True)
    p.add_argument("--confirm-reviewed-stage",required=True)
    p.add_argument("--reviewed-build",choices=tuple(lab.DEXERION_REVIEWS),default="stock")
    try:
        a=p.parse_args()
        lab.need(a.confirm_reviewed_stage=="exact-reviewed-stage")
        lab.root_argument(a.lab_root)
        print(make_lock(Path(a.lab_root),a.reviewed_build))
        return 0
    except Exception:
        print("HOLD: reviewed_disposable_asset_stage_unverified")
        return 1


if __name__=="__main__":
    raise SystemExit(main())
