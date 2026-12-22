import pathlib,hashlib,zipfile,subprocess as sp,shutil,json,struct
P=pathlib.Path
def sha(f):return hashlib.sha256(P(f).read_bytes()).hexdigest()
m=json.load(open('build-provenance.json'))
for k,n,h in [('setup',m['artifact'],'artifactSha256'),('installer','inspect/inner.exe','stockNsisSha256'),('browser','inspect/payload/Dexerion.exe','appExeSha256')]:
 b=P(n).read_bytes()
 pe=struct.unpack_from('<I',b,60)[0]
 off=pe+24
 assert struct.unpack_from("<H",b,pe+4)[0]==(0x14c if k=="installer" else 0x8664)
 base=112 if struct.unpack_from('<H',b,off)[0]==523 else 96
 assert b[pe:pe+4]==b'PE\x00\x00' and struct.unpack_from('<II',b,off+base+32)==(0,0)
 assert sha(n)==m[h]==m['windowsSignatures'][k]['fileSha256']
 print('PASS PE digest and empty certificate table',k,m[h])
assert sha('inspect/payload/resources/app.asar')==m['appAsarSha256']
print('PASS nested ASAR digest')
a=json.load(open('asar.json'))
assert len(m['checkedApplicationFiles'])==12 and all(a[n]==v for n,v in m['checkedApplicationFiles'].items())
print('PASS all twelve CI source hashes')
assert sha('inspect/win-src/code/build/installer/branded/Setup.xaml')==m['installerXamlSha256']
assert sha('inspect/win-src/code/code/assets/logo.png')==m['installerLogoSha256']
print('PASS Windows XAML and logo')
