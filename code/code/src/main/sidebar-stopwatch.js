'use strict';

function createStopwatch(now=()=>performance.now()) {
  let started=null, elapsed=0;
  return action=>{
    const at=now();
    if(action==='start') started ??= at;
    else if(action==='pause' && started!==null) { elapsed+=at-started;started=null; }
    else if(action==='reset') { elapsed=0;started=null; }
    return {elapsed:elapsed+(started===null?0:at-started),running:started!==null};
  };
}
module.exports={createStopwatch};
