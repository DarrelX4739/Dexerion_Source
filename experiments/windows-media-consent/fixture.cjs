'use strict';
// Private synthetic consent QA fixture. It does not launch a browser or grant consent.
const crypto = require('node:crypto');
const http = require('node:http');
const PAGE_SCRIPT = `'use strict';
(() => {
  const base=location.pathname.slice(0,-'/page'.length);
  const button=document.getElementById('begin');
  const report=(event)=>fetch(base+'/event',{
    method:'POST',headers:{'Content-Type':'text/plain'},body:event,cache:'no-store'
  });
  let reporting=Promise.resolve();
  const safeReport=(event)=>{ reporting=reporting.then(()=>report(event)).catch(()=>{}); };
  const first=document.documentElement.dataset.first;
  const other=first==='audio'?'video':'audio';
  const scenario=document.documentElement.dataset.scenario;
  function ask(constraint,label){
    let request;
    safeReport(label+'-invoked');
    try{request=navigator.mediaDevices.getUserMedia(constraint);}
    catch{safeReport(label+'-failed');return;}
    request.then(stream=>{
      const tracks=stream.getTracks();
      let stopped=true;
      for(const track of tracks){try{track.stop();}catch{stopped=false;}}
      const kinds=tracks.map(t=>t.kind).sort();
      const expected=Object.keys(constraint).sort();
      const matches=stopped&&kinds.length===expected.length&&kinds.every((v,i)=>v===expected[i]);
      safeReport(label+(matches?'-allowed':'-failed'));
    },error=>safeReport(label+(error?.name==='NotAllowedError'?'-denied':'-failed')));
  }
  button.addEventListener('click',async (event)=>{
    if(!event.isTrusted||button.disabled)return;
    button.disabled=true;
    if(scenario==='combined'){ask({audio:true,video:true},'first');return;}
    ask({[first]:true},'first');
    if(scenario==='single')return;
    try{
      const gate=await fetch(base+'/release',{cache:'no-store'});
      if(gate.status===204)ask({[other]:true},'second');
    }catch{}
  },{once:true});
})();
`;
const scriptHash = crypto.createHash('sha256').update(PAGE_SCRIPT).digest('base64');
const accepted = new Set(['first-invoked','first-allowed','first-denied','first-failed',
  'second-invoked','second-allowed','second-denied','second-failed']);
async function openFixture({first='audio',scenario='overlap'}={}) {
  if(!['audio','video'].includes(first)||!['overlap','single','combined'].includes(scenario)) {
    throw Error('fixture_mode_invalid');
  }
  const token='/'+crypto.randomBytes(16).toString('hex');
  const events=new Set(), sockets=new Set();
  let gate=null, origin='', served=false, openedGate=false, released=false, closed=false, clock=null;
  const handler=(req,res)=>{
    const reply=(status,body='')=>{
      res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'text/plain'});
      res.end(body);
    };
    if(closed||req.headers.host!==origin.slice('http://'.length))return reply(404);
    if(req.method==='GET'&&req.url===token+'/page'&&!served){
      served=true;
      res.writeHead(200,{
        'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; script-src 'sha256-"+scriptHash+
          "'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      });
      return res.end('<!doctype html><html lang="en" data-first="'+first+'" data-scenario="'+scenario+
        '"><meta charset="utf-8"><title>Dexerion synthetic consent fixture</title>'+
        '<button id="begin">Start synthetic test</button><script>'+PAGE_SCRIPT+'</script>');
    }
    if(req.method==='GET'&&req.url===token+'/release'&&served&&scenario==='overlap'&&!openedGate&&!released) {
      if(req.headers['sec-fetch-site']!=='same-origin')return reply(404);
      openedGate=true;
      const timer=setTimeout(()=>reply(408),12000);
      timer.unref();
      gate={reply};
      res.once('close',()=>{clearTimeout(timer);gate=null;});
      return;
    }
    if(req.method==='POST'&&req.url===token+'/event'&&served&&req.headers.origin===origin&&
       req.headers['content-type']==='text/plain'&&Number(req.headers['content-length'])<=24) {
      let n=0,body='';
      req.on('data',chunk=>{n+=chunk.length;if(n>24){req.destroy();return;}body+=chunk.toString('latin1');});
      return req.on('end',()=>{
        if(!accepted.has(body)||events.has(body)||(body.startsWith('second-')&&!released))return reply(400);
        const kind=body.split('-')[0];
        if(!body.endsWith('-invoked')&&(!events.has(kind+'-invoked')||
           [...events].some(e=>e.startsWith(kind+'-')&&!e.endsWith('-invoked'))))return reply(400);
        events.add(body);reply(204);
      });
    }
    return reply(404);
  };
  const server=http.createServer(handler);
  server.on('connection',socket=>{
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket));
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(0,'127.0.0.1',resolve);
  });
  origin='http://127.0.0.1:'+server.address().port;
  clock=setTimeout(()=>void close(),45000);
  clock.unref();
  function close(){
    if(closed)return Promise.resolve();
    closed=true;clearTimeout(clock);
    for(const socket of sockets)socket.destroy();
    return new Promise(resolve=>server.close(()=>resolve()));
  }
  return Object.freeze({
    url:origin+token+'/page',
    events:()=>Object.freeze([...events]),
    // Invoke only AFTER an independently observed exact owned native first dialog.
    releaseSecond:()=>{
      if(scenario!=='overlap'||!gate||released||!events.has('first-invoked')||
         [...events].some(e=>e.startsWith('first-')&&e!=='first-invoked'))return false;
      released=true;gate.reply(204);return true;
    },
    close,
  });
}
module.exports={openFixture};
