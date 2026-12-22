"""Only export bounded receipts and named synthetic UI frames, even on failure."""
import json, os, sys, struct
from pathlib import Path
from check import digest,require,SOURCE,TREE,ASAR
root=Path(sys.argv[1])
out=root/'evidence'
dest=root/'safe'
dest.mkdir(mode=0o700,parents=True)
def load(p,limit=16384):
    require(p.is_file() and not p.is_symlink() and p.stat().st_size<=limit,'file')
    return p.read_bytes()
def code(name):
    p=root/(name+'.exit')
    if not p.exists():return None
    v=int(load(p,5))
    require(0<=v<=255,'exit')
    return v
def write(name,value):
    (dest/name).write_text(json.dumps(value,indent=2)+'\n')
meta=dict(app=SOURCE,tree=TREE,asarPin=ASAR,review=os.environ['GITHUB_SHA'],
          reviewTree=os.environ['REVIEW_TREE'],run=os.environ['GITHUB_RUN_ID'],
          synthetic=True,captureExit=code('capture'),suiteExit=code('suite'))
stage=root/'frames'/'stage'
if stage.exists():
    name=load(stage,16).decode()
    if name in ['launch','window','start','sidebar','tasks','focus','workspace','done']:meta['captureStage']=name
write('provenance.json',meta)
if (root/'diagnostics.json').exists():
    d=json.loads(load(root/'diagnostics.json'))
    require(d['exit']==meta['suiteExit'],'status')
    write('diagnostics.json',d)
else:
    write('diagnostics.json',dict(exit=meta['suiteExit'],noCases=True,setup=True,partial=True,rows=[],expected=2))
if (out/'package.json').exists():
    pkg=json.loads(load(out/'package.json'))
    require(pkg['source']==SOURCE and pkg['tree']==TREE and pkg['asar']==ASAR,'app')
    write('package.json',pkg)
if (out/'desktop.json').exists():
    desktop=json.loads(load(out/'desktop.json'))
    require(desktop['asar']==ASAR and desktop['image']==pkg['image'],'installed')
    write('desktop.json',desktop)
    for spec in ['release-about','settings-library']:
        for phase in ['menu','click','end']:
            file=root/'frames'/(spec+'-'+phase+'.json')
            if file.exists():write(file.name,json.loads(load(file)))
    for name in ['release-about-end','settings-library-end']:
        p=root/'frames'/(name+'.png')
        if not p.exists():continue
        b=load(p,6*1024*1024)
        require(b[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',b[16:24])==(1280,900)
                and b.endswith(b'IEND\xaeB`\x82'),'frame')
        (dest/p.name).write_bytes(b)
    if meta['suiteExit']==0 and (out/'SHA256SUMS').exists():
        # Strict suite.cjs and finish.py completed. Never export dynamic titles.
        rows=json.loads(load(out/'tests.json'))
        require(len(rows)==8,'tests')
        write('all-pass.json',dict(passed=8,receipt=digest(out/'tests.json')))
files=sorted(dest.iterdir())
(dest/'SHA256SUMS').write_text(''.join(digest(p)+'  '+p.name+'\n' for p in files))
