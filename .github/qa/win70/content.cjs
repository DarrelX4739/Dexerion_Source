const fs=require('fs'),r=require('../../../code/build/node_modules/resedit'),a=require('assert/strict'),asar=require('../../../code/build/node_modules/@electron/asar');
const sha=b=>require('crypto').createHash('sha256').update(b).digest('hex');
const bytes=f=>fs.readFileSync(f),dir='inspect/payload/',exe=bytes(dir+'Dexerion.exe'),arch=dir+'resources/app.asar';
const res=r.NtExecutableResource.from(r.NtExecutable.from(exe));
const info=r.Resource.VersionInfo.fromEntries(res.entries)[0].getStringValues({lang:1033,codepage:1200});
a.equal(info.ProductName,'Dexerion');a.equal(info.FileVersion,'1.0.0');
a.equal(info.CompanyName,'scSpace');
console.log('PASS product/version',JSON.stringify(info));
const ico=bytes('inspect/win-src/code/code/assets/icon.ico'),icons=res.entries.filter(x=>x.type===3);
a.equal(ico.readUInt16LE(4),icons.length);
for(let i=0;i<icons.length;i++){
 const ptr=6+16*i,start=ico.readUInt32LE(ptr+12),size=ico.readUInt32LE(ptr+8);
 a.equal(sha(ico.subarray(start,start+size)),sha(Buffer.from(icons[i].bin)));
}
console.log('PASS exact icon images',icons.length);
const integrity=JSON.parse(Buffer.from(res.entries.find(x=>x.type==='INTEGRITY'&&x.id==='ELECTRONASAR').bin));
a.deepEqual(integrity,[{file:'resources\\app.asar',alg:'SHA256',value:sha(asar.getRawHeader(arch).headerString)}]);
console.log('PASS embedded ASAR header digest',integrity[0].value);
const expected=require('child_process').execFileSync('git',['-C','../../..','ls-files','code/code'],{encoding:'utf8'}).trim().split('\n').map(f=>f.slice(10)).filter(f=>!f.startsWith('dev/')&&f!=='TESTLOG.md');
const names=asar.listPackage(arch).map(x=>x.slice(1)).filter(f=>!asar.statFile(arch,f).files);
a.deepEqual(names.filter(x=>!x.startsWith('node_modules/adm-zip/')&&x!=='package.json').sort(),expected.sort());
const inv={};
for(const n of names){
 const b=asar.extractFile(arch,n);inv[n]=sha(b);
 if(n==='package.json'){
  const p=JSON.parse(b);a.equal(p.main,'main.js');a.equal(p.productName,'Dexerion');a.equal(p.version,'1.0.0');a.deepEqual(p.dependencies,{'adm-zip':'0.6.1'});
 }else if(n==='node_modules/adm-zip/package.json'){
  const {scripts,keywords,bugs,...pkg}=JSON.parse(bytes('../../../code/build/'+n));a.deepEqual(JSON.parse(b),pkg);
 }else a.equal(sha(b),sha(bytes((n.startsWith('node_modules/')?'../../../code/build/':'inspect/win-src/code/code/')+n)),n);
}
a.ok(!names.includes('update-build-info.json'));
fs.writeFileSync('asar.json',JSON.stringify(inv,null,2)+'\n');
console.log('PASS source member hashes',expected.length);
console.log('PASS ASAR inventory and production dependency',names.length);
console.log('PASS no updater enrollment file');
