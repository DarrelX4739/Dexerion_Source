'use strict';

// Scoped Library actions distinguish imported duplicates without changing the
// toolbar star's established URL-wide behaviour.
const folders=new Set(['bar','other']);
function mutateBookmarkEntry(roots,action,target) {
  const {folder,id,url}=target??{};
  if(!folders.has(folder)||!['move','remove'].includes(action)||typeof id!=='string'||!id||
     typeof url!=='string'||!url||!Array.isArray(roots?.[folder]))return {ok:false,reason:'stale'};
  const source=roots[folder];
  const indices=[];
  for(let i=0;i<source.length;i++){
    if(source[i]?.id===id&&source[i]?.url===url)indices.push(i);
    if(indices.length>1)return {ok:false,reason:'ambiguous'};
  }
  if(!indices.length)return {ok:false,reason:'stale'};
  const index=indices[0];
  const next={...roots,[folder]:source.filter((_,i)=>i!==index)};
  if(action==='move'){
    const to=folder==='bar'?'other':'bar';
    if(!Array.isArray(roots[to]))return {ok:false,reason:'stale'};
    if(roots[to].some(row=>row?.id===id&&row?.url===url))return {ok:false,reason:'ambiguous'};
    next[to]=[...roots[to],source[index]];
  }
  return {ok:true,roots:next};
}
module.exports={mutateBookmarkEntry};
