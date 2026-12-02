'use strict';

const fs=require('node:fs');
const path=require('node:path');

// One bounded read per file on a closed, disposable profile, never raw data
// or native identities in the receipt. Malformed/missing files stay unknown.
function read(profile, ...parts) {
  let fd;
  try {
    fd=fs.openSync(path.join(profile,...parts),'r');
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.size>1024*1024) return {status:'unreadable'};
    const bytes=Buffer.alloc(stat.size+1);
    const n=fs.readSync(fd,bytes,0,bytes.length,0);
    if(n!==stat.size) return {status:'unreadable'};
    return {status:'read',value:JSON.parse(bytes.toString('utf8',0,n))};
  } catch(e) { return {status:e.code==='ENOENT'?'missing':'unreadable'}; }
  finally { if(fd!==undefined) try {fs.closeSync(fd);} catch {} }
}

function validBookmarks(x,{alpha,pinned}) {
  const folders=Array.isArray(x?.tabFolders)?x.tabFolders:[];
  const travel=folders.find(f=>f?.name==='Travel'&&!f.parentId);
  const research=travel&&folders.find(f=>f?.name==='Research'&&f.parentId===travel.id);
  const reports=research&&folders.find(f=>f?.name==='Reports'&&f.parentId===research.id);
  return Boolean(reports && Array.isArray(x?.roots?.bar) && Array.isArray(x?.roots?.other) &&
    x.roots.bar.some(b=>b?.title==='Pinned link'&&b.url===pinned) &&
    x.roots.other.some(b=>b?.title==='Alpha'&&b.url===alpha&&b.tabFolderId===reports.id));
}

function restartFixtureReceipt({profile, cohort, liveCount, cleanExit, fixture}) {
  const out={cohort,liveCount,cleanExit,saved:'not-read',savedCount:null,selectedCount:null,
    defaultSelected:null,fixtureFile:'not-read',dataValid:null};
  if(!cleanExit)return out;
  const data=read(profile,'tabs.json');
  out.saved=data.status;
  if(data.status==='read'){
    const rows=data.value?.windows;
    if(!Array.isArray(rows))out.saved='unreadable';
    else {
      const selected=row=>{
        const url=row?.tabs?.[row?.activeIndex]?.url;
        return cohort==='search' ? url===fixture.selectedURL : /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(url);
      };
      out.savedCount=rows.length;
      out.selectedCount=rows.filter(selected).length;
      out.defaultSelected=rows.some(row=>row?.accountId==='default'&&selected(row));
    }
  }
  const search=cohort==='search';
  const dataFile=read(profile,'Accounts','default',search?'search-keywords.json':'bookmarks.json');
  out.fixtureFile=dataFile.status;
  if(dataFile.status==='read'){
    const x=dataFile.value;
    out.dataValid=search ? Array.isArray(x)&&x.length===2 &&
       Object.entries(fixture.rules).every(([keyword,target])=>x.some(rule=>rule?.keyword===keyword&&rule.target===target)) :
       validBookmarks(x,fixture);
  }
  return out;
}

module.exports={restartFixtureReceipt};
