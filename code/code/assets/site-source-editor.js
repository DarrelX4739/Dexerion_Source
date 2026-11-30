(()=>{
  'use strict';
  const LABELS={html:'HTML',htm:'HTML',css:'CSS',js:'JavaScript',mjs:'JavaScript',md:'Markdown',json:'JSON',svg:'SVG',xml:'XML',txt:'Plain text'};
  const fileLanguage=path=>LABELS[path.split('.').at(-1)?.toLowerCase()] || LABELS.txt;
  const MAX_FILE=120000, MAX_TOTAL=400000, MAX_FILES=24;
  const RE_HTML=/<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/?[A-Za-z][\w:-]*|\/?\s*>|\s+[A-Za-z_:][\w:-]{0,80}(?=\s*=)|"(?:[^"]*)"|'(?:[^']*)'|&(?:#x?[\da-f]+|[\w]+);/gi;
  const RE_CSS=/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|@[\w-]+|#[\da-f]{3,8}\b|[.][a-z_][\w-]*|[a-z_-][\w-]*|[+-]?(?:\d*\.)?\d+(?:[a-z%]+)?/gi;
  const RE_SCRIPT=/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\b(?:async|await|break|case|catch|class|const|continue|default|delete|do|else|export|extends|false|finally|for|function|if|import|in|instanceof|let|new|null|of|return|static|super|switch|this|throw|true|try|typeof|undefined|var|void|while|yield)\b|\b\d[\w.]*\b/g;
  function grammar(language){
    if(['HTML','SVG','XML'].includes(language))return [RE_HTML, word=>word.startsWith('<!--')?'comment':word.startsWith('<')||word.includes('>')?'keyword':/^[\"']/.test(word)?'string':'property'];
    if(language==='CSS')return [RE_CSS, word=>word.startsWith('/*')?'comment':/^[\"']/.test(word)?'string':/^[+\-.\d]/.test(word)&&/\d/.test(word)?'number':'property'];
    if(['JavaScript','JSON'].includes(language))return [RE_SCRIPT, word=>word.startsWith('/')?'comment':/^[\"'`]/.test(word)?'string':/^\d/.test(word)?'number':'keyword'];
    return [null,null];
  }
  function highlight(doc, target, source, language){
    const [expression,type]=grammar(language);
    const fragment=doc.createDocumentFragment();
    let at=0, count=0;
    if(expression){
      for(const match of source.matchAll(expression)){
        if(++count>12000)break; // Keep exceptionally token-dense files responsive.
        if(match.index>at)fragment.append(source.slice(at,match.index));
        const token=doc.createElement('span');
        token.className='site-token-'+type(match[0]);
        token.textContent=match[0];
        fragment.append(token);
        at=match.index+match[0].length;
      }
    }
    fragment.append(source.slice(at)+(source.endsWith('\n')?' ':''));
    target.replaceChildren(fragment);
  }
  function projectFiles(artifact){
    const input=Array.isArray(artifact.files)&&artifact.files.length?artifact.files:[{path:'index.html',content:artifact.html||''}];
    return new Map(input.map(f=>[f.path,String(f.content??'').replace(/\r\n?/g,'\n')]));
  }
  function mount(container,{artifact:initial,chatId,index,bridge,renderPreview,messageId}){
    const doc=container.ownerDocument;
    const node=(tag,cls,text)=>{
      const el=doc.createElement(tag);
      if(cls)el.className=cls;
      if(text!=null)el.textContent=text;
      return el;
    };
    const button=(label,cls='btn ghost')=>{
      const el=node('button',cls,label);
      el.type='button';
      return el;
    };
    let artifact=initial, files=projectFiles(artifact), base=projectFiles(artifact);
    let active=files.keys().next().value, mode='code', busy=false, highlightFrame=0, seenPreview=null, latestDurable;
    const root=node('section','site-editor');
    root.setAttribute('aria-label','Website source editor');
    const top=node('header','site-editor-top');
    const identity=node('div','site-editor-identity');
    identity.append(node('p','site-editor-kicker','Website project'),node('h1','site-editor-title',artifact.title||'Untitled website'));
    const nav=node('div','site-editor-mode');
    nav.setAttribute('role','group');
    nav.setAttribute('aria-label','Workspace view');
    const showCode=button('Code'), showPreview=button('Preview');
    showCode.setAttribute('aria-controls','website-code');
    showPreview.setAttribute('aria-controls','website-preview');
    nav.append(showCode,showPreview);
    const save=button('Save','btn site-editor-save');
    save.title='Save changes (Ctrl or Command + S)';
    top.append(identity,nav,save);

    const layout=node('div','site-editor-layout'); layout.id='website-code';
    const rail=node('aside','site-editor-files'); rail.setAttribute('aria-label','Project files');
    const filesTitle=node('h2','site-editor-label','Files');
    const fileList=node('div','site-editor-file-list');
    const fileBar=node('div','site-editor-file-controls');
    const add=button('Add file'), remove=button('Remove');
    fileBar.append(add,remove);
    const addBox=node('div','site-editor-new'); addBox.hidden=true;
    const nameBox=node('input'); nameBox.placeholder='assets/site.css';
    nameBox.setAttribute('aria-label','New file path');
    nameBox.maxLength=160;
    const create=button('Create'), cancel=button('Cancel');
    addBox.append(nameBox,create,cancel);
    rail.append(filesTitle,fileList,fileBar,addBox);

    const work=node('div','site-editor-work');
    const meta=node('div','site-editor-meta');
    const fileLabel=node('div','site-editor-label'); fileLabel.id='site-editor-file-label';
    const langLabel=node('span','site-editor-language');
    const wrapLines=button('Wrap lines','btn ghost site-editor-wrap');
    wrapLines.title='Fit long lines without changing the file';
    const copy=button('Copy file');
    meta.append(fileLabel,langLabel,wrapLines,copy);
    const well=node('div','site-editor-well');
    const paint=node('pre','site-editor-highlight'); paint.setAttribute('aria-hidden','true');
    const ink=node('code'); paint.append(ink);
    const input=node('textarea','site-editor-input');
    input.spellcheck=false; input.wrap='off'; input.autocomplete='off'; input.autocapitalize='off';
    input.setAttribute('aria-labelledby',fileLabel.id);
    function setWrap(wrapped){
      // Wrap only the view. Save, copy and version comparison all continue
      // to use the original textarea value with no extra line breaks.
      well.classList.toggle('is-wrapped',wrapped);
      input.wrap=wrapped?'soft':'off';
      wrapLines.setAttribute('aria-pressed',String(wrapped));
      if(wrapped)input.scrollLeft=0;
      syncScroll();
    }
    wrapLines.onclick=()=>setWrap(input.wrap!=='soft');
    setWrap(true);
    well.append(paint,input); work.append(meta,well);
    layout.append(rail,work);

    const preview=node('div','site-editor-preview'); preview.id='website-preview';
    preview.setAttribute('aria-label','Preview of saved website');
    preview.hidden=true;
    const previewMessage=node('p','site-editor-preview-error');
    previewMessage.setAttribute('role','status');previewMessage.hidden=true;
    function reportPreview(message){
      previewMessage.textContent=message||'';previewMessage.hidden=!message;
      if(message&&!previewMessage.isConnected)preview.prepend(previewMessage);
    }
    const foot=node('footer','site-editor-footer');
    const version=node('span','site-editor-version');
    const status=node('div','site-editor-status'); status.setAttribute('role','status');
    const revert=button('Discard changes');
    const archive=node('select','site-editor-history');
    archive.setAttribute('aria-label','Earlier saved versions');
    const restore=button('Restore');
    foot.append(version,status,revert,archive,restore);
    root.append(top,layout,preview,foot);
    container.replaceChildren(root);

    const dirty=()=>files.size!==base.size || [...files].some(([name,source])=>base.get(name)!==source);
    const tell=(message,failed=false)=>{
      status.textContent=message;
      status.classList.toggle('is-error',failed);
    };
    function paintCode(){
      highlightFrame=0;
      highlight(doc,ink,input.value,fileLanguage(active));
      syncScroll();
    }
    function syncScroll(){
      paint.scrollTop=input.scrollTop;
      paint.scrollLeft=input.scrollLeft;
    }
    function update(){
      const changed=dirty();
      save.disabled=busy||!changed;
      save.textContent=busy?'Saving…':'Save';
      input.readOnly=busy;
      add.disabled=busy||files.size>=MAX_FILES;
      create.disabled=busy||files.size>=MAX_FILES;
      remove.disabled=busy||files.size<=1;
      revert.hidden=!changed;
      revert.disabled=busy;
      archive.disabled=busy||changed;
      restore.disabled=busy||changed||!archive.value;
      version.textContent='v'+(Number(artifact.version)||1)+(changed?(mode==='preview'?' · Draft not shown':' · Unsaved changes'):latestDurable===false?' · This session only':'');
    }
    function openFile(path){
      if(!files.has(path))return;
      active=path;
      fileLabel.textContent=path; fileLabel.title=path;
      langLabel.textContent=fileLanguage(path);
      input.value=files.get(path);
      input.setSelectionRange(0,0); input.scrollTop=input.scrollLeft=0;
      paintCode();
      for(const b of fileList.children){
        b.setAttribute('aria-pressed',String(b.dataset.file===active));
      }
    }
    function paintFiles(preferred){
      fileList.replaceChildren();
      for(const path of files.keys()){
        const b=button(path,'site-editor-file');
        b.dataset.file=path; b.title=path;
        b.onclick=()=>openFile(path);
        fileList.append(b);
      }
      openFile(files.has(preferred)?preferred:files.keys().next().value);
    }
    function paintVersions(){
      const earlier=Array.isArray(artifact.history)?artifact.history:[];
      archive.replaceChildren();
      const none=node('option','','Earlier versions');
      none.value=''; archive.append(none);
      for(const old of earlier){
        if(!old?.at)continue;
        const oldVersion=node('option','','v'+(Number(old.artifact?.version)||1)+' · '+(old.note||'Earlier save'));
        oldVersion.value=String(old.at); archive.append(oldVersion);
      }
      archive.hidden=restore.hidden=!earlier.length;
    }
    function revealPreview(){
      if(seenPreview===artifact)return;
      try{
        const current=preview.querySelector('.dxa-site');
        if(typeof current?.__dxaReload==='function')current.__dxaReload(artifact);
        else {
          preview.replaceChildren();
          if(!renderPreview(preview,artifact,reportPreview))throw new Error('The preview could not be opened.');
        }
        const frame=preview.querySelector('iframe.dxa-frame');
        frame?.classList.remove('dxa-frame-phone','dxa-frame-tablet');
        seenPreview=artifact;
      }catch(err){reportPreview(err?.message||'The preview could not be opened.')}
    }
    function show(next){
      mode=next;
      layout.hidden=mode!=='code';
      preview.hidden=mode!=='preview';
      showCode.setAttribute('aria-pressed',String(mode==='code'));
      showPreview.setAttribute('aria-pressed',String(mode==='preview'));
      if(mode==='preview')revealPreview();
      update();
    }
    function revision(){
      return {expectedVersion:Number(artifact.version)||1,expectedUpdatedAt:Number(artifact.updatedAt)||0};
    }
    async function commit(restoring=false){
      if(busy||(!restoring&&!dirty())||(restoring&&(dirty()||!archive.value)))return;
      let payload={chatId,index,expectedMessageId:messageId||'',...revision()};
      if(restoring)payload.at=Number(archive.value);
      else{
        const candidates=[...files].map(([path,content])=>({path,content}));
        if(candidates.some(f=>!f.content.trim()||f.content.length>MAX_FILE)||candidates.reduce((sum,f)=>sum+f.content.trim().length,0)>MAX_TOTAL||
          !candidates.some(f=>/\.html?$/i.test(f.path))){
          tell('Include an HTML file and keep all files nonempty and within the project size limits.',true);
          return;
        }
        payload={...payload,files:candidates,note:'edited in Website Code'};
      }
      busy=true; update();
      tell(restoring?'Restoring the selected version…':'Saving project files…');
      try{
        const result=await bridge.invoke(restoring?'dex:ai-artifact-restore':'dex:ai-artifact-source-save',payload);
        if(!result?.ok||result.artifact?.kind!=='site')throw new Error(result?.error||'The project could not be saved.');
        const editorState={path:active,text:input.value,start:input.selectionStart,end:input.selectionEnd,top:input.scrollTop,left:input.scrollLeft};
        artifact=result.artifact;
        latestDurable=result.durable;
        base=projectFiles(artifact); files=new Map(base);
        paintFiles(active);paintVersions();
        if(active===editorState.path&&input.value===editorState.text){
          input.setSelectionRange(editorState.start,editorState.end);
          input.scrollTop=editorState.top;input.scrollLeft=editorState.left;syncScroll();
        }
        if(mode==='preview')revealPreview();
        const warnings=(Array.isArray(result.warnings)?result.warnings:[]).join(' ');
        tell((restoring?'Restored':'Saved')+' v'+(Number(artifact.version)||1)+(latestDurable===false?' for this session only.':'.')+(warnings?' '+warnings:''));
      }catch(err){tell(err?.message||'Save failed. Your draft is still here.',true)}
      finally{busy=false;update()}
    }
    input.addEventListener('input',()=>{
      files.set(active,input.value);
      update();
      tell('');
      if(!highlightFrame)highlightFrame=doc.defaultView.requestAnimationFrame(paintCode);
    });
    input.addEventListener('scroll',syncScroll);
    showCode.onclick=()=>show('code');
    showPreview.onclick=()=>show('preview');
    save.onclick=()=>void commit();
    archive.onchange=update;
    restore.onclick=()=>void commit(true);
    copy.onclick=async()=>{
      try{await doc.defaultView.navigator.clipboard.writeText(input.value);tell('Copied '+active+'.')}
      catch{tell('Could not copy this file.',true)}
    };
    revert.onclick=()=>{files=new Map(base);paintFiles(active);update();tell('Discarded the unsaved changes.')};
    add.onclick=()=>{addBox.hidden=false;nameBox.focus()};
    cancel.onclick=()=>{addBox.hidden=true;nameBox.value='';add.focus()};
    create.onclick=()=>{
      const path=nameBox.value.trim();
      if(!/^[\w.-]+(?:\/[\w.-]+)*$/.test(path)||path.split('/').some(part=>part==='.'||part==='..')||
          !Object.hasOwn(LABELS,path.split('.').at(-1)?.toLowerCase())||[...files.keys()].some(f=>f.toLowerCase()===path.toLowerCase())){
        tell('Use a unique, relative file path such as assets/app.mjs.',true); return;
      }
      files.set(path,''); addBox.hidden=true; nameBox.value='';
      paintFiles(path);update();input.focus();tell('New file. Add its contents before saving.');
    };
    nameBox.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();create.click()}};
    remove.onclick=()=>{
      if(files.size<=1)return;
      const removed=active; files.delete(removed);paintFiles();update();
      tell('Removed '+removed+' from the draft. Save to apply.');fileList.firstElementChild?.focus();
    };
    root.addEventListener('keydown',event=>{
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
        event.preventDefault(); void commit();
      }
    });
    doc.defaultView.addEventListener('beforeunload',event=>{
      if(!dirty())return;
      event.preventDefault();event.returnValue=true;
    });
    paintFiles();paintVersions();show('code');update();
    return root;
  }
  window.DexSiteEditor={mount};
})();
