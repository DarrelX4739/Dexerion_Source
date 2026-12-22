const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {admit}=require('../../../.github/updates/windows-release-trust.cjs');
const {verifyDraft}=require('../../../.github/updates/verify-draft.cjs');
const r=require('./build-provenance.json');
const hash=crypto.createHash('sha256').update(fs.readFileSync('./Dexerion-Setup-Branded.exe')).digest('hex');
test('default Windows policy stops without configured publisher',()=>a.throws(()=>admit(r,hash),/Configure the approved/));
test('real NotSigned receipt refused at Setup with existing unit-test dummy fingerprint',()=>{
 a.throws(()=>admit(r,hash,{policy:'authenticode',publisherPin:'d'.repeat(64)}),/Missing or untrusted timestamped Windows signature: setup/);
});
test('draft checker rejects absent QA enrollment before asset evaluation',()=>{
 a.throws(()=>verifyDraft([],null,null),/Missing reviewed versioned update identity/);
});
