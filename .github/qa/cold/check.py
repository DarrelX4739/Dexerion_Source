"""Verify an exact local wrapper or the current job's freshly rebuilt artifacts."""
from pathlib import Path
import hashlib,json,subprocess as sp,sys,tempfile,tarfile
SOURCE='854d834a311741c6dbd2f3d4154d3f6958a323fd'
TREE='c252b6b8c5c219a08e819df0f0598db08d5d6ebd'
ASAR='ab426f4cdb28ecf15f062229d788966e9fb1b42e9bae194780368ffa0d16c2db'
LOCK='06bdf4ae7061f4136e1431863bbabe3aec616e8e96c69fbc70e3a1b5dc24e315'
LOCAL=('35f53755345fc4f706042c8210b82990511d247b7a686aa8ecc94c544ea883b4',
       '2a841596c5e4bd08db51f3bc2a3c4ecaaec1d7ed7a0bf96d04a14afb04381a2b')
def require(test, why):
    if not test:
        raise RuntimeError(why)
def digest(file):
    h=hashlib.sha256()
    with Path(file).open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):
            h.update(chunk)
    return h.hexdigest()
def checkout(app):
    def git(*args):
        return sp.check_output(['git','-C',app,*args],text=True).strip()
    require(git('log','-1','--format=%H %T')==SOURCE+' '+TREE,'app identity')
    require(not git('status','--porcelain','--untracked-files=all'),'app not clean')
    require(digest(app/'code/build/package-lock.json')==LOCK,'lock')
    require(not (app/'code/code/update-build-info.json').exists(),'unexpected enrollment')
def verify(app,wrapper,image,asar,local):
    checkout(app)
    hashes=(digest(wrapper),digest(image))
    if local:
        require(hashes==LOCAL,'local package identity')
    require(digest(asar)==ASAR,'packaged app mismatch')
    src=app/'.github/packaging/linux-installer'
    stub=(src/'extractor.sh').read_text().rstrip()
    prefix=(stub.replace('__ARCHIVE_LINE__',str(len(stub.splitlines())+1))+'\n').encode()
    with wrapper.open('rb') as stream:
        require(stream.read(len(prefix))==prefix,'wrapper header')
        with tarfile.open(fileobj=stream,mode='r|gz') as archive:
            found=set()
            for entry in archive:
                name=entry.name.removeprefix('./')
                if name=='Dexerion.AppImage' or name.startswith('runtime/resources/app/') and entry.isfile():
                    require(name not in found and entry.isfile(),'duplicate or missing member')
                    found.add(name)
                    h=hashlib.sha256()
                    f=archive.extractfile(entry)
                    for buf in iter(lambda:f.read(1024*1024),b''):
                        h.update(buf)
                    if name=='Dexerion.AppImage':
                        expected=hashes[1]
                    else:
                        file=Path(name).name
                        origin=src/file if (src/file).is_file() else app/'code/code/assets'/file
                        expected=digest(origin)
                    require(h.hexdigest()==expected,'shipped file mismatch')
            files='dexi-run-right.png index.html install.cjs logo.png main.cjs package.json preload.cjs setup-progress.css style.css view.js'
            require(found=={'Dexerion.AppImage'}|{'runtime/resources/app/'+f for f in files.split()},'setup manifest')
    sp.run([wrapper,'--verify'],check=True,timeout=90)
    with tempfile.TemporaryDirectory() as td:
        member='resources/app.asar'
        sp.run([image,'--appimage-extract',member],cwd=td,check=True,timeout=60,stdout=sp.DEVNULL)
        require(digest(Path(td)/'squashfs-root'/member)==ASAR,'embedded ASAR')
    return dict(source=SOURCE,tree=TREE,lock=LOCK,wrapper=hashes[0],image=hashes[1],asar=ASAR,
                package='preserved local' if local else 'fresh runner build')
if __name__=='__main__':
    mode,*args=sys.argv[1:]
    require(mode in ('local','hosted') and len(args)==5,'arguments')
    app,wrapper,image,asar,out=map(lambda x:Path(x).resolve(),args)
    if mode=='hosted':
        import os
        require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted','hosted job required')
    doc=verify(app,wrapper,image,asar,mode=='local')
    out.write_text(json.dumps(doc,indent=2)+'\n')
    print('Verified checkout, wrapper, 10 Setup files, AppImage and embedded ASAR')
