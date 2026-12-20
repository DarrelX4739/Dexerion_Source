import sys,json
from pathlib import Path
from check import digest,require,ASAR,SOURCE,TREE

def finish(out,wrapper,image):
    screens=['welcome','options','finish','finish-launch','cold-relaunch']
    allowed={s+'.png' for s in screens}|{'package.json','desktop.json','tests.json'}
    require({p.name for p in out.iterdir()}==allowed,'output allowlist')
    require(all(p.is_file() and not p.is_symlink() for p in out.iterdir()),'regular files only')
    package=json.loads((out/'package.json').read_text())
    ui=json.loads((out/'desktop.json').read_text())
    require(package['source']==SOURCE and package['tree']==TREE,'checkout')
    require(package['wrapper']==digest(wrapper) and package['image']==ui['image']==digest(image),'package changed')
    require(ui['asar']==package['asar']==ASAR and ui['firstPID']!=ui['coldPID'],'identity')
    require(all(ui[k] is True for k in ('cleanInstall','restoredLocalTab','profileSentinel')),'desktop result')
    require(len(json.loads((out/'tests.json').read_text()))==8,'test count')
    for label in screens:
        data=(out/(label+'.png')).read_bytes()
        require(data.startswith(b'\x89PNG\r\n\x1a\n') and data.endswith(b'IEND\xaeB`\x82'),'invalid PNG')
    with (out/'SHA256SUMS').open('x') as stream:
        for name in sorted(allowed):
            print(digest(out/name),name,sep='  ',file=stream)

if __name__=='__main__':
    finish(*map(Path,sys.argv[1:]))
