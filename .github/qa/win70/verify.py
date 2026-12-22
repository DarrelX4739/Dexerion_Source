import hashlib,json,zipfile,struct
from pathlib import Path as P
def j(n):return json.loads(P(n).read_bytes())
def sha(b):return hashlib.sha256(b).hexdigest()
src='70d46ba4baf310747de845b6126f70f0045477c0'
review='33c2dc219b567f60d425af40aaafbf7a06383dce'
tree='461b2797936e28bba796ca77a4726e3e4bf5712a'
outer='72c010cc9ff1ca733addc00d79f9ce856ddf587d'
exe='Dexerion-Setup-Branded.exe'
id='50964224679'
z=P('package.zip').read_bytes()
assert len(z)==128588604 and sha(z)=='ad64a18be16022a043e3941364212fb872d685caa8f1725dbd1b22973943287e'
print('PASS original ZIP',len(z),sha(z))
op='package'
with zipfile.ZipFile(op+'.zip') as f:
 assert not f.testzip() and sorted(f.namelist())==sorted(['host-receipt.json']+([exe,exe+'.sha256','build-provenance.json'] if op=='package' else []))
 h=json.loads(f.read('host-receipt.json'))
 assert [h[k] for k in 'source tree review reviewTree operation run attempt runtime'.split()]==[src,tree,review,outer,op,id,'1','win32 x64 v24.24.0']
 m=json.loads(f.read('build-provenance.json'))
 assert [m[k] for k in 'sourceCommit toolingCommit sourceTree reviewCommit reviewTree run platform scope artifact'.split()]==[src,src,tree,review,outer,id,'windows-x64','unsigned package only',exe]
 assert m['updateEnrolled'] is False and m['electronZipSha256']=='bad2e25648b1365c48a22dab323db22bf5147891ddc0be1ff3ca08234d28d8f9'
 assert m['lockSha256']==sha(P('../../../code/build/package-lock.json').read_bytes())
 assert all(m['windowsSignatures'][k]['status']=='NotSigned' and m['windowsSignatures'][k]['timestamped'] is False for k in ['browser','installer','setup'])
 b=f.read(exe)
 assert sha(b)==m['artifactSha256'] and len(b)==m['artifactBytes'] and f.read(exe+'.sha256').decode().split()==[sha(b),exe]
 print('PASS Setup',len(b),sha(b))
 for n in f.namelist():P(n).write_bytes(f.read(n))
