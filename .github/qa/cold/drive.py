"""Run inside run.sh's dedicated Xvfb with empty HOME. No source or debug launch."""
import json,os,subprocess as sp,sys,time,uuid
from pathlib import Path
from check import ASAR, digest, require, checkout
from display import Screen, wait_for

def clean(home):
    dest=home/'.local/opt/Dexerion'
    menu=home/'.local/share/applications/com.dexerion.browser.desktop'
    profile=home/'.config/Dexerion'
    require(not any(p.exists() or p.is_symlink() for p in [dest,menu,profile]),'not a clean first install')
    return dest,menu,profile

def installed(dest,menu,image,app,expected):
    require(image.is_file() and not image.is_symlink() and os.access(image,os.X_OK),'executable')
    require(digest(image)==expected,'installed image digest')
    require((dest/'.dexerion-setup').read_bytes()==b'Dexerion package installer v1\n','marker')
    icon=dest/'Dexerion.png'
    require(digest(icon)==digest(app/'code/code/assets/logo.png'),'icon')
    entry=sp.check_output(['node','-e',
        'process.stdout.write(require(process.argv[1]).desktopEntry(process.argv[2],process.argv[3]))',
        app/'.github/packaging/linux-installer/install.cjs',image,icon])
    require(menu.read_bytes()==entry,'menu entry')

def drive(app,setup,asar,out):
    checkout(app)
    doc=json.loads((out/'package.json').read_text())
    require(digest(setup)==doc['wrapper'] and digest(asar)==doc['asar']==ASAR,'artifact drift')
    home=Path.home()
    dest,menu,profile=clean(home)
    image=dest/'Dexerion.AppImage'
    screen=Screen()
    print('stage: graphical first install',flush=True)
    proc=sp.Popen([setup],cwd=home,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    def wizard():
        require(proc.poll() is None,'Setup stopped')
        return screen.find('Dexerion Setup')
    w=wait_for(wizard,'wizard')
    setup_exe=Path('/proc',str(screen.pid(w)),'exe').resolve(strict=True)
    require(setup_exe.name=='dexerion-setup' and setup_exe.parent.name=='runtime'
            and setup_exe.parents[1].name.startswith('dexerion-setup.')
            and setup_exe.parents[2]==Path(os.environ['TMPDIR']).resolve(),'Setup window owner')
    require(digest(setup_exe)==digest(asar.parents[1]/'dexerion-bin'),'Setup runtime')
    def stage(label):
        time.sleep(1)
        require(wizard().id==w.id,'wizard changed')
        screen.shot(out/(label+'.png'))
        screen.enter(w)
    stage('welcome')
    require(not dest.exists() and not menu.exists(),'installation before consent')
    stage('options')
    require(digest(out/'welcome.png')!=digest(out/'options.png'),'options did not appear')
    wait_for(lambda: menu.is_file() and image.is_file(),'menu and image',90)
    installed(dest,menu,image,app,doc['image'])
    # Only now, after installation, provide a local session with no network page.
    profile.mkdir(parents=True,exist_ok=False)
    url='about:blank#branded-setup-'+uuid.uuid4().hex[:8]
    title=url+' — Dexerion'
    (profile/'settings.json').write_text(json.dumps(dict(autoUpdate=False,welcomeDaily=False,
        onboardingDecision='finished',restoreSession=True)))
    (profile/'tabs.json').write_text(json.dumps(dict(windows=[dict(accountId='default',activeIndex=0,
        tabs=[dict(url=url,title='Branded Setup smoke')],groups=[])])))
    sentinel=profile/'fixture.txt'
    sentinel.write_text('preserve')
    stage('finish')
    require(proc.wait(timeout=30)==0,'Finish exit')
    def witness(label):
        print('stage: '+label,flush=True)
        win=wait_for(lambda:screen.find(title),label,90)
        pid=screen.pid(win)
        require(pid>1,'window PID')
        sp.run(['node',app/'.github/updates/inspect-linux-upgrade-launch.cjs',str(pid),image,asar,title,title],check=True)
        require(sentinel.read_text()=='preserve','profile')
        time.sleep(.5)
        screen.shot(out/(label+'.png'))
        # Independent native New Tab witness after checking the restored cold tab.
        if label=='cold-relaunch':
            from Xlib import X,XK
            from Xlib.ext import xtest
            win.set_input_focus(X.RevertToParent,X.CurrentTime)
            screen.d.sync()
            if screen.d.get_input_focus().focus.id==win.id:
                for key,action in [('Control_L',X.KeyPress),('t',X.KeyPress),('t',X.KeyRelease),('Control_L',X.KeyRelease)]:
                    xtest.fake_input(screen.d,action,screen.d.keysym_to_keycode(XK.string_to_keysym(key)))
                screen.d.sync()
                time.sleep(2)
                if screen.pid(win)==pid:
                    screen.shot(out.parent/'frames'/'native-tab.png')
        screen.close(win)
        wait_for(lambda:not Path('/proc',str(pid)).exists() and not screen.find(title),'complete exit',45)
        return pid
    first=witness('finish-launch')
    installed(dest,menu,image,app,doc['image'])
    # No tabs or settings writes between launches. Use the installed desktop entry.
    sp.run(['gio','launch',menu],cwd=home,check=True,timeout=15)
    second=witness('cold-relaunch')
    require(first!=second,'process reuse')
    installed(dest,menu,image,app,doc['image'])
    require(sentinel.read_text()=='preserve','profile after cold close')
    (out/'desktop.json').write_text(json.dumps(dict(firstPID=first,coldPID=second,cleanInstall=True,
        launch='checked Finish',cold='gio launch after PID exit',restoredLocalTab=True,
        profileSentinel=True,menuSha256=digest(menu),entrypoint='~/.local/opt/Dexerion/Dexerion.AppImage',
        image=digest(image),asar=digest(asar)),indent=2)+'\n')
if __name__=='__main__':
    require(os.geteuid()!=0 and os.environ.get('DISPLAY','').startswith(':'),'private Xvfb required')
    drive(*(Path(v).resolve() for v in sys.argv[1:]))
