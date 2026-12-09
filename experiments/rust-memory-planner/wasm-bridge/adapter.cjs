'use strict';
const STRIDE=24, END=0xffffffff, MAX_ROWS=65536;
function makeRustPlanner(instance,reference){
  const e=instance?.exports;
  let usable=false;
  try {
    usable=e?.memory instanceof WebAssembly.Memory&&
      ['dx_abi_version','dx_reserve_rows','dx_run','dx_result_address'].every(k=>typeof e[k]==='function')&&
      e.dx_abi_version()===1;
  } catch {} // Rust is optional during the isolated evaluation.
  const fallback=(...args)=>reference.orderedEligibleGroups(...args);
  const state={wasmCalls:0,fallbackCalls:0};
  function useFallback(args){state.fallbackCalls++;return fallback(...args);}
  function region(offset,length) {
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||
       offset+length>e.memory.buffer.byteLength)throw Error('Rust buffer outside Wasm heap');
    return new DataView(e.memory.buffer,offset,length);
  }
  return {state,rank(snaps,now,floor){
    const args=[snaps,now,floor];
    if(!usable||!Array.isArray(snaps)||snaps.length===0||snaps.length>MAX_ROWS||
        !Number.isSafeInteger(now)||!Number.isSafeInteger(floor)||floor<0)return useFallback(args);
    try{
      const ids=new Map(), eligible=new Uint8Array(snaps.length), keys=new Uint32Array(snaps.length);
      const address=e.dx_reserve_rows(snaps.length);
      if(!address)throw Error('Rust reservation failed');
      const view=region(address,snaps.length*STRIDE);
      let count=0;
      for(const [i,s] of snaps.entries()){
        if(!s||typeof s!=='object'||typeof s.url!=='string'||!Number.isSafeInteger(s.lastActive)||
           !Number.isFinite(s.memMB)||s.memMB<0||!Number.isSafeInteger(s.pid)||s.pid<0||
           (typeof s.winId!=='string'&&!Number.isSafeInteger(s.winId))||
           (typeof s.tabId!=='string'&&!Number.isSafeInteger(s.tabId)))return useFallback(args);
        // Exact original JS key and predicate; no Rust URL, profile or focus policy.
        const key=s.pid||('t:'+s.winId+':'+s.tabId);
        if(!ids.has(key))ids.set(key,ids.size);
        const gid=ids.get(key),ok=reference.isEligible(s,now,floor);
        const pos=i*STRIDE;
        keys[i]=gid;eligible[i]=ok?1:0;if(ok)count++;
        view.setUint32(pos,gid,true);view.setUint32(pos+4,eligible[i],true);
        view.setFloat64(pos+8,s.lastActive,true);view.setFloat64(pos+16,s.memMB,true);
      }
      const out=e.dx_run();
      if(!Number.isInteger(out)||out<0||out>2*snaps.length) throw Error('bad Rust result length');
      const bytes=region(e.dx_result_address(),out*4);
      const seen=new Uint8Array(snaps.length),groupsSeen=new Set(),groups=[];
      let group=[],gid=-1,admitted=0;
      for(let j=0;j<out;j++){
        const i=bytes.getUint32(j*4,true);
        if(i===END){
          if(!group.length||groupsSeen.has(gid))throw Error('bad Rust group identity');
          groupsSeen.add(gid);groups.push(group);group=[];gid=-1;continue;
        }
        if(i>=snaps.length||!eligible[i]||seen[i]||(gid>=0&&gid!==keys[i]))throw Error('Rust result not a valid partition');
        seen[i]=1;gid=keys[i];admitted++;group.push(snaps[i]);
      }
      if(group.length||admitted!==count)throw Error('incomplete Rust result');
      state.wasmCalls++;return groups;
    }catch{
      usable=false;return useFallback(args);
    }
  }};
}
module.exports={makeRustPlanner};
