'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { setImmediate: tick } = require('node:timers/promises');
const { test } = require('node:test');
const vm = require('node:vm');
const {openFixture} = require('./fixture.cjs');
function request(url,{method='GET',headers={},body}={}) {
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{method,headers:{...headers,...(body===undefined?{}:{'Content-Length':Buffer.byteLength(body)})}},res=>{
      let page='';
      res.setEncoding('utf8');
      res.on('data',s=>page+=s);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,page}));
    });
    req.on('error',reject);
    req.end(body);
  });
}
const path = (f,s) => f.url.replace(/page$/,s);
const post = (f,body,origin=new URL(f.url).origin) => request(path(f,'event'),{
  method:'POST',headers:{origin,'Content-Type':'text/plain'},body
});
test('one exact loopback document and hashed script; reject wrong nonce, host and replay',async()=>{
  const f=await openFixture();
  try {
    assert.match(f.url,/^http:\/\/127\.0\.0\.1:[0-9]+\/[0-9a-f]{32}\/page$/);
    assert.equal((await request(new URL('/alien',f.url))).status,404);
    assert.equal((await request(f.url,{headers:{host:'other.invalid'}})).status,404);
    const r=await request(f.url);
    assert.equal(r.status,200);
    const code=/<script>([\s\S]+)<\/script>/.exec(r.page)[1];
    assert.ok(r.headers['content-security-policy'].includes("'sha256-"+crypto.createHash('sha256').update(code).digest('base64')+"'"));
    assert.match(r.headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.equal((await request(f.url)).status,404);
  } finally {await f.close();}
});
test('exact origin + short enum + finite one-time release; duplicate and premature states fail closed',async()=>{
  const f=await openFixture();
  try {
    assert.equal((await post(f,'first-invoked')).status,404);
    assert.equal(f.releaseSecond(),false);
    assert.equal((await request(f.url)).status,200);
    assert.equal((await post(f,'first-invoked','http://wrong.invalid')).status,404);
    assert.equal((await post(f,'sensitive content')).status,400);
    assert.equal((await post(f,Buffer.from([...Buffer.from('first-invoked')].map(b=>b|128)))).status,400);
    assert.equal((await post(f,'first-allowed')).status,400);
    assert.equal((await post(f,'x'.repeat(40))).status,404);
    assert.equal((await post(f,'second-invoked')).status,400);
    assert.equal((await request(path(f,'release'))).status,404);
    assert.equal((await post(f,'first-invoked')).status,204);
    assert.equal((await post(f,'first-invoked')).status,400);
    const opened=request(path(f,'release'),{headers:{'sec-fetch-site':'same-origin'}});
    let done=false;
    for(let i=0;i<50&&!done;i++){done=f.releaseSecond();if(!done)await tick();}
    assert.equal(done,true);
    assert.equal((await opened).status,204);
    assert.equal(f.releaseSecond(),false);
    assert.equal((await request(path(f,'release'),{headers:{'sec-fetch-site':'same-origin'}})).status,404);
    assert.equal((await post(f,'second-allowed')).status,400);
    assert.equal((await post(f,'second-invoked')).status,204);
    assert.equal((await post(f,'first-allowed')).status,204);
    assert.equal((await post(f,'first-denied')).status,400);
    assert.equal((await post(f,'second-denied')).status,204);
    assert.deepEqual(f.events(),['first-invoked','second-invoked','first-allowed','second-denied']);
    assert.equal(Object.isFrozen(f.events()),true);
  } finally {await f.close();}
});
test('first already settled cannot release second; closed or wrong modes cannot continue',async()=>{
  await assert.rejects(openFixture({first:'x'}),/fixture_mode_invalid/);
  const f=await openFixture({scenario:'single'});
  try{
    await request(f.url);
    assert.equal((await post(f,'first-invoked')).status,204);
    assert.equal((await post(f,'first-denied')).status,204);
    assert.equal((await request(path(f,'release'),{headers:{'sec-fetch-site':'same-origin'}})).status,404);
    assert.equal(f.releaseSecond(),false);
    assert.equal((await post(f,'second-allowed')).status,400);
  }finally{await f.close();}
  await f.close();
});
test('exact page script issues opposite call only after release and stops returned synthetic tracks immediately',async()=>{
  const f=await openFixture({first:'video'});
  let script;
  try{script=/<script>([\s\S]+)<\/script>/.exec((await request(f.url)).page)[1];}finally{await f.close();}
  let start,unblock,stopCount=0;
  const records=[];
  const calls=[];
  const button={disabled:false,addEventListener(event,handler,{once}){assert.equal(event,'click');assert.equal(once,true);start=handler;}};
  vm.runInNewContext(script,{location:{pathname:'/x/page'},
    document:{documentElement:{dataset:{scenario:'overlap',first:'video'}},getElementById:()=>button},
    navigator:{mediaDevices:{getUserMedia(constraints){
      const kind=Object.keys(constraints)[0];calls.push(kind);
      if(kind==='video')return Promise.resolve({getTracks:()=>[{kind:'video',stop:()=>stopCount++}]});
      return Promise.reject({name:'NotAllowedError'});
    }}},
    fetch:(url,opts)=>{
      if(url.endsWith('/release'))return new Promise(resolve=>unblock=resolve);
      records.push([opts.body,stopCount]);return Promise.resolve({status:204});
    }
  });
  await start({isTrusted:false});
  assert.deepEqual(calls,[]);
  const run=start({isTrusted:true});
  await tick();
  assert.deepEqual(calls,['video']);
  assert.deepEqual(records,[['first-invoked',0],['first-allowed',1]]);
  unblock({status:204});await run;await tick();
  assert.deepEqual(calls,['video','audio']);
  assert.deepEqual(records.slice(2),[['second-invoked',1],['second-denied',1]]);
});
