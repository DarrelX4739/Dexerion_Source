'use strict';
async function initDownloadRule() {
  const form=document.getElementById('download-rule-form');
  const ext=document.getElementById('download-rule-ext');
  const choose=document.getElementById('download-rule-choose');
  const remove=document.getElementById('download-rule-remove');
  const current=document.getElementById('download-rule-current');
  const status=document.getElementById('download-rule-status');
  if(!form||!ext||!choose||!remove||!current||!status)return;
  let rule;
  function render(next, populate=true) {
    rule=next;
    if(populate) ext.value=rule?.extension||'';
    current.textContent=rule ? '.'+rule.extension+' → '+rule.folder : 'No file type rule set.';
    choose.textContent=rule ? 'Change rule' : 'Choose folder';
    remove.hidden=!rule;
  }
  function busy(active) { ext.disabled=choose.disabled=remove.disabled=active; }
  function say(text, error=false) {
    status.textContent=text;
    status.toggleAttribute('data-error',error);
  }
  try {
    render(await window.dexerion.invoke('dex:download-rule'));
    busy(false);
  } catch { say('Could not load the download rule.',true); return; }
  form.onsubmit=async e=>{
    e.preventDefault();
    const input=ext.value.trim();
    if(!/^\.?[a-z0-9]{1,12}$/i.test(input)){say('Enter one file extension, such as pdf.',true);ext.focus();return;}
    busy(true);
    say('');
    try{
      const next=await window.dexerion.invoke('dex:download-rule-choose',input);
      if(next){render(next);say('Download rule saved.');}
      else {say('No change.');}
    }catch(err){say(String(err.message||err).replace(/^.*Error: /,''),true);}
    finally{busy(false);choose.focus();}
  };
  remove.onclick=async()=>{
    busy(true);
    say('');
    try{await window.dexerion.invoke('dex:download-rule-remove');render(null);say('Download rule removed.');}
    catch{say('Could not remove the download rule.',true);}
    finally{busy(false);(rule?remove:ext).focus();}
  };
}
initDownloadRule();
