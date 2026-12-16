'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {deflateSync}=require('node:zlib');
const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const page=process.env.DEX_SNIP_SOURCE||path.resolve(__dirname,'../../code/src/renderer/snip.html');
const phase=process.env.DEX_SNIP_PHASE||'candidate';
assert(['stock','candidate'].includes(phase));

// A valid screenshot-shaped PNG with reproducible bytes, never user content.
// RGB noise is deliberate to put several MiB through the actual state machine.
const crcTable=Array.from({length:256},(_,i)=>{
  let n=i;for(let b=0;b<8;b++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n>>>0;
});
function png(width,height,seed=0x12abad99) {
  const rb=width*3+1, rows=Buffer.alloc(rb*height);
  let n=seed;
  for(let y=0;y<height;y++)for(let x=1;x<rb;x++){
    n^=n<<13;n^=n>>>17;n^=n<<5;rows[y*rb+x]=n&255;
  }
  const u32=x=>{const b=Buffer.alloc(4);b.writeUInt32BE(x>>>0);return b;};
  const chunk=(type,data)=>{
    const all=Buffer.concat([Buffer.from(type),data]);
    let crc=0xffffffff;
    for(const b of all)crc=(crc>>>8)^crcTable[(crc^b)&255];
    return Buffer.concat([u32(data.length),all,u32(~crc)]);
  };
  const ih=Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])]);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',ih),chunk('IDAT',deflateSync(rows,{level:1})),chunk('IEND',Buffer.alloc(0))]);
}
const primary='data:image/png;base64,'+png(1280,720).toString('base64');
const second='data:image/png;base64,'+png(80,60,31).toString('base64');
function fixture(t){
  const calls=[],events=[],revoked=[];
  let state={cancel:true,fail:false};
  let count=0;
  const dom=new JSDOM(fs.readFileSync(page,'utf8'),{
    runScripts:'dangerously',url:'file:///isolated-dexerion-test/snip.html',
    beforeParse(w){
      w.dexerion={on(){},invoke:async (key,body)=>{
        calls.push(key);
        if(key==='dex:snip-save'||key==='dex:snip-attach'||key==='dex:snip-copy') {
          assert.equal(body.dataUrl,primary);
          if(key==='dex:snip-save') {
            assert.equal(body.kind,'full');
            if(state.fail)throw new Error('fixture save error');
            return {canceled:state.cancel};
          }
          return true;
        }
        return true;
      }};
      w.HTMLMediaElement.prototype.load=function(){};
      w.URL.createObjectURL=()=> 'blob:fixture/clip-'+ ++count;
      w.URL.revokeObjectURL=u=>revoked.push(u);
    },
  });
  t.after(()=>dom.window.close());
  const w=dom.window;
  const item=id=>w.document.getElementById(id);
  const image=item('pv-img'),video=item('pv-vid'),pane=item('preview');
  for(const ev of ['load','error'])image.addEventListener(ev,()=>events.push(ev));
  return {w,item,image,video,pane,calls,events,revoked,state,
    imageBytes:()=>Buffer.byteLength(image.getAttribute('src')||''),
    lexical:expr=>w.eval(expr),
  };
}
function released(f) {
  const want=phase==='stock'?Buffer.byteLength(primary):0;
  assert.equal(f.imageBytes(),want);
  assert.equal(f.lexical('previewUrl'),null);
  return want;
}
test('retake drops only the discarded source while keeping all later image operations',async t=>{
  const f=fixture(t);
  f.w.showPreview(primary,'full');
  assert.equal(f.imageBytes(),Buffer.byteLength(primary));
  assert(!f.pane.hidden);
  f.item('pv-retake').click();
  assert(f.pane.hidden);
  const bytes=released(f);
  // If a previous decoder had a completed/failed queued event, no existing
  // preview handler can reinsert its data. Real Blink ordering checked separately.
  f.image.dispatchEvent(new f.w.Event('load'));
  f.image.dispatchEvent(new f.w.Event('error'));
  assert.deepEqual(f.events,['load','error']);
  assert.equal(released(f),bytes);
  f.w.showPreview(second,'snip');
  assert.equal(f.image.getAttribute('src'),second);
  assert.equal(f.lexical('previewUrl'),second);
  assert(!f.pane.hidden&&!f.image.hidden&&f.video.hidden);
  t.diagnostic(JSON.stringify({phase,path:'retake',visibleSourceBytes:Buffer.byteLength(primary),discardedDomSourceBytes:bytes}));
});
test('preview Close discards the prior source, and does not touch the frozen backdrop',t=>{
  const f=fixture(t);
  f.item('frozen').src=second;
  f.w.showPreview(primary,'snip');
  f.item('pv-close').click();
  assert(f.pane.hidden);
  t.diagnostic(JSON.stringify({phase,path:'close',discardedDomSourceBytes:released(f)}));
  assert.equal(f.item('frozen').getAttribute('src'),second);
  assert(!f.calls.includes('dex:snip-dismiss'));
});
test('video takes over the preview without keeping the discarded image or changing Blob ownership',t=>{
  const f=fixture(t);
  const video=new f.w.Blob(['synthetic video payload'],{type:'video/webm'});
  f.w.showPreview(primary,'snip');
  f.w.showVideoPreview(video,17);
  assert(f.image.hidden&&!f.video.hidden&&!f.pane.hidden);
  assert.equal(f.video.getAttribute('src'),'blob:fixture/clip-1');
  assert.equal(f.lexical('recVideoBlob'),video);
  assert.match(f.item('pv-meta').textContent,/Recording/);
  t.diagnostic(JSON.stringify({phase,path:'video replacement',discardedDomSourceBytes:released(f)}));
  f.w.showPreview(second,'full');
  assert.equal(f.image.getAttribute('src'),second);
  assert.deepEqual(f.revoked,['blob:fixture/clip-1']);
  assert.equal(f.lexical('recVideoBlob'),null);
});
test('save cancel/failure keep the valid current image; save/copy/attach still use the exact image',async t=>{
  const f=fixture(t);
  f.w.showPreview(primary,'full');
  await f.item('pv-save').onclick();
  assert(!f.pane.hidden);
  assert.equal(f.image.getAttribute('src'),primary);
  assert.equal(f.lexical('previewUrl'),primary);
  f.state.fail=true;
  await f.item('pv-save').onclick();
  assert.equal(f.lexical('previewUrl'),primary);
  assert(!f.pane.hidden);
  f.state.fail=false;
  f.state.cancel=false;
  await f.item('pv-save').onclick();
  // An accepted dismiss ends the overlay. Exercise each subsequent success
  // in a fresh overlay with the identical source and full IPC sequence.
  const copy=fixture(t),attach=fixture(t);
  copy.w.showPreview(primary,'full');
  attach.w.showPreview(primary,'full');
  await copy.item('pv-copy').onclick();
  await attach.item('pv-attach').onclick();
  assert.deepEqual([...f.calls,...copy.calls,...attach.calls],['dex:snip-save','dex:snip-save','dex:snip-save','dex:snip-dismiss','dex:snip-copy','dex:snip-dismiss','dex:snip-attach','dex:snip-dismiss']);
});

// Exercise the actual Snip controller. Only image decoding, canvas and IPC
// are inert. Replies are released independently of the originating gesture.
const settle = () => new Promise(resolve => setImmediate(resolve));
async function areaFixture(t) {
  const { w, item } = fixture(t);
  const requests = [];
  w.dexerion.invoke = (key, body) => new Promise((resolve, reject) => {
    requests.push({ key, body, resolve, reject });
  });
  w.Image = class {
    get naturalWidth() { return 320; }
    get naturalHeight() { return 240; }
    get complete() { return true; }
    set src(value) { queueMicrotask(() => this.onload()); }
  };
  w.HTMLCanvasElement.prototype.getContext = () => ({
    fillRect() {}, drawImage() {}, save() {}, restore() {},
  });
  w.HTMLCanvasElement.prototype.toDataURL = () => second;
  const bounds = { x: 0, y: 0, width: 320, height: 240 };
  await w.setFrozenFrame({ ...bounds, parts: [{ bounds, dataUrl: second }] });
  item('stage').setPointerCapture = () => {};
  function drag() {
    for (const [type, n] of [['pointerdown', 40], ['pointermove', 180], ['pointerup', 180]]) {
      item('stage').dispatchEvent(new w.MouseEvent(type, { clientX: n, clientY: n, bubbles: true }));
    }
    return !item('actions').hidden;
  }
  function escape() { w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })); }
  const keys = () => requests.map(r => r.key);
  assert(drag());
  return { w, item, requests, keys, drag, escape };
}

for (const cause of ['copy false dismiss', 'copy rejected dismiss', 'escape rejected dismiss']) {
  test('area redraw after ' + cause, async t => {
    const f = await areaFixture(t);
    const expected = [];
    if (cause.startsWith('copy')) {
      f.item('a-copy').click();
      await settle();
      expected.push('dex:snip-copy');
      assert.deepEqual(f.keys(), expected);
      f.requests[0].resolve(true);
      await settle();
      assert.match(f.item('toast').textContent, /Copied/);
    } else f.escape();
    expected.push('dex:snip-dismiss');
    assert.deepEqual(f.keys(), expected);
    assert(!f.drag(), 'blocked before release');
    const close = f.requests.at(-1);
    if (cause.includes('false')) close.resolve(false);
    else close.reject(new Error('dismiss unavailable'));
    await settle();
    assert(f.item('actions').hidden && f.item('sel').hidden);
    assert(f.drag(), 'fresh drag after failed dismissal');
    assert.deepEqual(f.keys(), expected, 'no replay');
    f.item('close').click();
    f.escape();
    assert.deepEqual(f.keys(), [...expected, 'dex:snip-dismiss']);
    f.requests.at(-1).resolve(true);
    await settle();
    assert(!f.drag());
    f.escape();
    assert.equal(f.requests.length, expected.length + 1);
  });
}

test('area dismissal coalesces while pending and pagehide wins over rejection', async t => {
  const f = await areaFixture(t);
  f.escape();
  f.item('close').click();
  f.escape();
  assert.deepEqual(f.keys(), ['dex:snip-dismiss']);
  f.w.dispatchEvent(new f.w.Event('pagehide'));
  const next = await areaFixture(t);
  f.requests[0].reject(new Error('late'));
  await settle();
  assert(!f.drag());
  assert(!next.item('actions').hidden);
  assert.deepEqual(next.keys(), []);
});

test('area retry stays manual through cancellation, false, rejection and success', async t => {
  const f = await areaFixture(t);
  const selection = f.w.eval('rect');
  for (const [index, action] of ['save', 'copy', 'copy', 'copy'].entries()) {
    f.item('a-' + action).click();
    f.item('a-copy').click();
    await settle();
    assert.equal(f.requests.length, index + 1);
    const request = f.requests[index];
    assert.equal(request.key, 'dex:snip-' + action);
    assert.equal(request.body.dataUrl, second);
    if (index === 2) request.reject(new Error('clipboard unavailable'));
    else request.resolve([{ canceled: true }, false, null, true][index]);
    await settle();
    if (index < 3) {
      assert(!f.item('actions').hidden);
      assert.equal(f.w.eval('rect'), selection);
      assert.equal(f.requests.length, index + 1);
      assert.match(f.item('toast').textContent, index ? /Capture failed/ : /Save cancelled/);
    }
  }
  assert(f.item('actions').hidden);
  assert.equal(f.requests.length, 5);
  assert.equal(f.requests[4].key, 'dex:snip-dismiss');
  f.requests[4].resolve(true);
  await settle();
  assert(!f.drag());
});

test('failed exit does not revive stale area jobs on identical replacement bounds', async t => {
  const f = await areaFixture(t);
  f.item('a-copy').click();
  await settle();
  f.escape();
  f.requests[1].resolve(false);
  await settle();
  assert(f.drag());
  f.item('a-save').click();
  await settle();
  f.requests[0].resolve(true);
  await settle();
  assert.deepEqual(f.keys(), ['dex:snip-copy', 'dex:snip-dismiss', 'dex:snip-save']);
  assert(f.item('actions').hidden);
  assert.doesNotMatch(f.item('toast').textContent, /Copied/);
  f.requests[2].resolve({ canceled: true });
  await settle();
  assert(!f.item('actions').hidden);
});
