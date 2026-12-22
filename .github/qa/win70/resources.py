import struct,json,hashlib
from pathlib import Path
m=json.load(open('build-provenance.json'))
b=Path(m['artifact']).read_bytes()
u=lambda pos:struct.unpack_from('<I',b,pos)[0]
pe=u(60)
assert b[pe:pe+6]==b'PE\0\0d\x86'
opt=pe+24
assert u(opt+112+8*4+4)==0
def offset(rva):
 for i in range(struct.unpack_from('<H',b,pe+6)[0]):
  h=opt+struct.unpack_from('<H',b,pe+20)[0]+40*i
  if u(h+12)<=rva<u(h+12)+u(h+16):return u(h+20)+rva-u(h+12)
 raise ValueError()
clr=offset(u(opt+112+14*8))
start=offset(u(clr+24));end=start+u(clr+28)
i=start
while i+4<=end:
 size=u(i)
 if size==0:i+=4;continue
 assert i+size+4<=end
 data=b[i+4:i+4+size]
 digest=hashlib.sha256(data).hexdigest()
 print(size,digest,[k for k,v in m.items() if v==digest])
 if digest==m['stockNsisSha256']:Path('inspect/inner.exe').write_bytes(data)
 i=start+((i-start+4+size+7)//8)*8
assert Path('inspect/inner.exe').is_file()
