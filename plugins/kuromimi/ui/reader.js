"use strict";
// One metadata request for the selected experiment. Filtering and folder navigation stay local.
let closeReader=()=>{};
const kinds={fig:'图片',tab:'表格',report:'报告'};
const extOf=path=>path.split('.').pop().toLowerCase();
const imageTypes={png:'png',jpg:'jpeg',jpeg:'jpeg',webp:'webp',svg:'svg+xml'};
// File tabs belong to the host. Panel rows share these small, theme-aware glyphs.
function fileIcon(path){
  const ext=extOf(path);
  const type=ext==='pdf'?'pdf':
    Object.hasOwn(imageTypes,ext)||['eps','tif','tiff'].includes(ext)?'photo':
    ['csv','tsv','xls','xlsx'].includes(ext)?'spreadsheet':
    ['json','jsonl','ipynb','htm','html','py','js','yaml','yml'].includes(ext)?'code':
    ['md','markdown','txt','docx','tex','rst'].includes(ext)?'document':'file';
  const svg=icon(type);
  svg.dataset.fileIcon=type;
  return svg
}
function toolButton(label,key,run){
  const b=node('button',null,'tool-icon');b.append(icon(key));b.title=label;
  b.setAttribute('aria-label',label);b.onclick=run;return b
}
function barOf(...items){
  const bar=node('div',null,'reader-bar');bar.append(...items);return bar
}
function size(n){return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB'}
// Codex owns the file tab. Only a deliberate file click opens it.
async function openNative(args){
  if(!nativeFiles)return false;
  const workspace=state;
  try{
    const file=await call('native_preview',{id:state.id,...args});
    if(workspace!==state)return true;
    if(agy){
      const opened=await AgyHost.openFileView(file.uri||file.path);
      nativeFiles=AgyHost.nativeFiles;
      return opened
    }
    if(!file.path)return false;
    const result=await rpc('openai/files/open',{path:file.path});
    return !result?.isError&&result?.success!==false
  }catch{return false}
}
// Share the experiment disclosure with the chat list. Only index the open experiment.
async function syncView(reuse=false){
  if(!state.sync.supported)return add(node('p','同步功能需要 macOS 或 Windows。'));
  const current=state,old=state.filterVersion||0;
  let exp=(old?state.historySelections?.[old]:state.experiment)||'';
  let data,kind='',changedOnly=false,query='',preview=null,dispose=()=>{},request=0,refreshed=0;
  const key=name=>JSON.stringify(['Sync',old,name]);
  const branches=new Map(),folders=(state.openFolders??=new Set());
  const view=node('div',null,'reader'),tree=node('div',null,'sync-tree'),listing=node('div',null,'browser-list');
  const count=node('small'),controls=node('div',null,'sync-controls');
  const types=select({'':'全部类型',...kinds},kind,v=>{kind=v;changedOnly=false;query='';browse()},'文件类型');
  const actions=barOf(),reload=toolButton('刷新列表','sync',()=>guard(()=>load(false)));
  const auto=toolButton('','play',()=>guard(async()=>{
    if(!await ask(auto.title+'？',data.enabled?'保留已下载的文件。':'仅在成果变更时下载，可能覆盖本地同名文件。'))return;
    await call(data.enabled?'disable_sync':'enable_sync');await load(false)
  }));
  const pull=toolButton('同步当前实验或所选类型','download',()=>guard(async()=>{
    const range=kind?kinds[kind]:'全部成果';
    if(!await ask('同步「'+exp+'」的'+range+'？','仅下载新增或变化的文件，可能覆盖本地同名文件。'))return;
    await call('sync_outputs',{experiment:exp,...(kind?{module:kind}:{})});await load(false)
  }));
  const diff=toolButton('仅看变更','filter',()=>{changedOnly=!changedOnly;browse()});
  const reveal=toolButton(fileLabel(),state.sync.windows?'folder':'finder',()=>guard(()=>call('open_folder',{experiment:exp,...(kind?{module:kind}:{})})));
  const find=input('搜索文件名');find.type='search';
  find.oninput=()=>{query=find.value;draw()};
  controls.append(types,reload);
  if(!old)controls.append(auto);
  actions.append(find,count);
  if(!old)actions.append(diff,reveal,pull);
  types.disabled=auto.disabled=true;
  listing.hidden=true;
  view.append(controls,tree,listing);add(view);
  const active=()=>state===current&&view.isConnected&&(state.filterVersion||0)===old;
  const pathOf=f=>f.path.split('/').slice(1);
  const inventory=name=>({id:current.id,...(name?{experiment:name}:{}),...(old?{version:String(old)}:{})});
  function selectName(name){
    if(old){state.historySelections??={};state.historySelections[old]=name}
    else selectExperiment(name);
    exp=name;query='';changedOnly=false;request++
  }
  function leave(){
    dispose();dispose=()=>{};preview=null;
    listing.hidden=true;tree.hidden=controls.hidden=false;listing.replaceChildren()
  }
  function toggleBranch(name){
    if(locked)return;
    const next=exp===name?'':name;
    if(exp&&branches.has(exp))foldExperiment(branches.get(exp).toggle,false);
    selectName(next);info('');
    types.disabled=true;
    if(!next){
      if(!data)load(true).catch(e=>info(e.message,true));
      return
    }
    const branch=branches.get(name);
    // Keep the previous fold at its natural height during collapse.
    if(actions.isConnected&&actions.parentNode!==branch.detail){
      actions.replaceWith(node('div',null,'reader-bar sync-placeholder'))
    }
    actions.remove();
    branch.detail.querySelector('.sync-placeholder')?.remove();
    branch.rows.replaceChildren(node('div',null,'reader-spin'));
    foldExperiment(branch.toggle,true);
    load(true).catch(e=>info(e.message,true))
  }
  let displayedVersionCount;
  function outline(experiments,head){
    const names=ordered(experiments,'experiment',n=>n);
    if(head!==displayedVersionCount){
      displayedVersionCount=head;
      controls.querySelector('[aria-label="主线范围"]')?.remove();
      if(head>1){
        const versions=Object.fromEntries(Array.from({length:head},(_,i)=>['v'+(head-i),'主线 '+(head-i)+(i?' · 只读':' · 当前')]));
        controls.prepend(select(versions,'v'+(old||head),value=>{
          const n=Number(value.slice(1));state.filterVersion=n===head?0:n;
          return show('Sync',true)
        },'主线范围'))
      }
    }
    if(!tree.childNodes.length||JSON.stringify([...branches.keys()])!==JSON.stringify(names)){
      branches.clear();tree.replaceChildren();
      for(const name of names){
        const branch=experimentDisclosure(name,exp===name,'同步成果');
        const rows=node('div',null,'browser-rows');
        branch.detail.className='sync-detail';
        branch.detail.append(rows);
        branch.toggle.onclick=()=>toggleBranch(name);
        tree.append(branch.line,branch.fold);
        branches.set(name,{...branch,rows})
      }
      if(!names.length)tree.append(node('p','暂无实验。'))
    }
  }
  function setup(packet){
    if(!old)state.experiments=packet.experiments;
    if(exp&&!packet.experiments.includes(exp))selectName('');
    outline(packet.experiments,packet.versionCount);
    data=packet;state.sync=packet;
    types.disabled=!exp||!old&&packet.excluded.includes(exp);
    auto.disabled=false;
    auto.title=packet.enabled?'暂停工作区自动同步':'启用工作区自动同步';
    auto.setAttribute('aria-label',auto.title);
    auto.setAttribute('aria-pressed',String(packet.enabled));
    auto.replaceChildren(icon(packet.enabled?'pause':'play'));
    mimi.observe(packet.enabled);
    browse()
  }
  async function load(cache,background=false){
    const name=exp,seq=++request;
    const fresh=()=>active()&&seq===request&&name===exp;
    const entry=cache&&state.pages?.get(key(name));
    const cached=entry&&Date.now()-entry.time<30000;
    if(cached){
      setup(entry.data);
      if(Date.now()-entry.time<1200||!fresh())return
    }
    try{
      const packet=await call('published_files',inventory(name));
      if(!fresh())return;
      if(packet.id!==current.id)throw Error('工作区已变更，请重新打开。');
      rememberPage(key(name),packet);
      refreshed=Date.now();
      if(preview||background&&(locked||owner||switcher.open))return;
      if((background||cached)&&data&&JSON.stringify({...data,listing:null})===JSON.stringify({...packet,listing:null})){
        data.listing=packet.listing;return
      }
      setup(packet)
    }catch(e){
      if(!fresh())return;
      if(!cached&&!background&&!branches.size)tree.replaceChildren(node('p','无法读取，点击刷新重试。'));
      if(!cached&&!background&&!branches.get(name)?.detail.contains(actions)){
        const rows=branches.get(name)?.rows;
        if(rows)rows.replaceChildren(node('p','无法读取，点击刷新重试。'));
      }
      throw e
    }
  }
  function onReturn(){
    if(!active()||locked||preview||owner||switcher.open||document.hidden||!data?.enabled||
       Date.now()-refreshed<1500||view.contains(document.activeElement))return;
    refreshed=Date.now();
    load(false,true).catch(()=>{if(active())info('无法刷新同步状态，请稍后重试。',true)})
  }
  window.addEventListener('focus',onReturn);
  document.addEventListener('visibilitychange',onReturn);
  closeReader=()=>{
    request++;leave();window.removeEventListener('focus',onReturn);
    document.removeEventListener('visibilitychange',onReturn);closeReader=()=>{}
  };
  function visibleFiles(){
    return data.files.filter(f=>f.path.split('/')[0]===exp&&(!kind||pathOf(f)[0]===kind))
  }
  function browse(){
    const branch=branches.get(exp);
    if(!branch)return;
    if(!old&&data.excluded.includes(exp)){
      actions.remove();
      branch.rows.replaceChildren(node('p','此实验已移除本地副本。请在实验菜单中恢复同步。'));return
    }
    const loading=branch.rows.firstElementChild?.classList.contains('reader-spin');
    const start=loading&&branch.detail.offsetHeight;
    const visible=visibleFiles(),pending=visible.filter(f=>f.pending).length;
    if(!pending)changedOnly=false;
    count.textContent=old?visible.length+' 个文件 · 只读':pending?pending+' 待同步':visible.length+' 个文件';
    pull.disabled=diff.disabled=!pending;
    diff.setAttribute('aria-pressed',String(changedOnly));
    find.value=query;
    if(actions.parentNode!==branch.detail)branch.detail.prepend(actions);
    draw();
    // Smooth the second resize when the SSH response arrives after the fold opens.
    if(start&&!branch.fold.getAnimations().length&&matchMedia('(prefers-reduced-motion:no-preference)').matches){
      branch.detail.animate([{height:start+'px'},{height:branch.detail.offsetHeight+'px'}],
        {duration:155,easing:'cubic-bezier(.2,0,0,1)'})
    }
  }
  function draw(){
    const branch=branches.get(exp);
    if(!branch||!branch.detail.contains(actions))return;
    const keyword=query.trim().toLocaleLowerCase();
    const list=visibleFiles().filter(f=>(!changedOnly||f.pending)&&(!keyword||pathOf(f).join('/').toLocaleLowerCase().includes(keyword)));
    const collator=new Intl.Collator(undefined,{numeric:true});
    function render(parent,files,depth){
      const groups=new Map(),leaves=[];
      for(const file of files){
        const parts=pathOf(file);
        if(keyword||depth===parts.length-1)leaves.push([keyword?parts.join('/'):parts[depth],file]);
        else{
          const dir=parts[depth];
          if(!groups.has(dir))groups.set(dir,[]);
          groups.get(dir).push(file)
        }
      }
      const sort=([a],[b])=>collator.compare(a,b);
      for(const [folder,items] of [...groups].sort(sort)){
        const path=items[0].path.split('/').slice(0,depth+2).join('/');
        const b=node('button',null,'browser-item sync-folder');
        b.append(icon('down'),icon('folder'),node('span',folder),node('small',items.length));
        const inner=node('div',null,'sync-children'),fold=disclosureFold(b,inner,folders.has(path));
        if(!fold.inert)render(inner,items,depth+1);
        b.onclick=()=>{
          const on=fold.inert;
          if(on&&!inner.childNodes.length)render(inner,items,depth+1);
          if(on)folders.add(path);else folders.delete(path);
          foldExperiment(b,on)
        };
        parent.append(b,fold)
      }
      for(const [label,file] of leaves.sort(sort)){
        const b=node('button',null,'browser-item');
        b.title=label;
        b.append(fileIcon(file.path),node('span',label));
        if(file.pending&&!old){const dot=node('i',null,'change-dot');dot.title=file.local?'有更新':'待下载';b.append(dot)}
        b.append(node('small',size(file.size)));
        const args=()=>({id:state.id,experiment:exp,listing:data.listing,path:file.path});
        b.onclick=()=>guard(async()=>{if(!await openNative(args())&&active())await read(file)});
        if(nativeFiles&&(file.local||file.diff)){
          const menu=moreButton('文件操作 '+label,entry=>{
            if(file.diff)entry('查看修改','diff',async()=>{
              if(!await openNative({...args(),action:'diff'}))await read(file,true)
            });
            if(file.local)entry(fileLabel(),data.windows?'folder':'finder',()=>call('open_folder',{experiment:exp,module:pathOf(file)[0]}))
          });
          const item=row(b,menu);item.className='line native-row';parent.append(item)
        }else parent.append(b)
      }
    }
    const fragment=document.createDocumentFragment();
    render(fragment,list,kind?1:0);
    if(!fragment.childNodes.length)fragment.append(node('p',keyword?'没有匹配的文件。':changedOnly?'没有待同步的变更。':'暂无可读文件。'));
    branch.rows.replaceChildren(fragment)
  }
  async function read(file,showDiff=false){
    leave();info('');
    const scope={id:state.id,experiment:exp};
    const token=preview={},current=()=>view.isConnected&&preview===token;
    const back=toolButton('返回文件列表','back',()=>{leave();branches.get(exp)?.toggle.focus({preventScroll:true})});
    const name=node('strong',file.path.split('/').pop(),'reader-name');name.title=file.path;
    const head=barOf(back,fileIcon(file.path),name),body=node('div',null,'preview-body'),tools=barOf();
    controls.hidden=tree.hidden=true;listing.hidden=false;listing.replaceChildren(head,tools,body);
    back.focus({preventScroll:true});
    if(file.local)head.append(toolButton(fileLabel(),data.windows?'folder':'finder',()=>guard(()=>call('open_folder',{experiment:exp,module:pathOf(file)[0]}))));
    async function displayDiff(){
      const result=await call('review_diff',{path:file.path});if(!current())return;
      dispose();tools.replaceChildren();body.replaceChildren();
      const patch=node('div',null,'patch');
      for(const t of result.patch.split('\n'))patch.append(node('div',t,t.startsWith('+')?'addition':t.startsWith('-')?'removal':t.startsWith('@@')?'hunk':''));
      body.append(patch);if(!result.patch)body.append(node('p','文件内容相同。'));
      if(result.limited)body.append(node('p','差异过长，仅显示前一部分。'));
      tools.append(btn('返回预览',()=>read(file)))
    }
    const compare=toolButton('查看修改','diff',()=>guard(async()=>{
      if(!await openNative({...scope,listing:data.listing,path:file.path,action:'diff'}))await displayDiff()
    }));
    if(file.diff){compare.disabled=true;head.append(compare)}
    if(showDiff)return displayDiff();
    const ext=extOf(file.path);
    if(['docx','eps','tif','tiff'].includes(ext)){
      body.append(node('p','此格式请同步后使用本地应用打开。'));return
    }
    const spinner=node('div',null,'reader-spin');body.append(spinner);
    try{
      let bytes,offset=0;
      do{
        const part=await call('published_read',{...scope,listing:data.listing,path:file.path,...(offset?{start:offset}:{})});
        if(!current())return;
        if(part.size!==file.size||part.size>24*1024*1024)throw Error('文件已更新，请刷新。');
        bytes??=new Uint8Array(part.size);
        const block=atob(part.data);
        if(!block.length&&offset<part.size)throw Error('预览中断，请重试。');
        for(let i=0;i<block.length;i++)bytes[offset++]=block.charCodeAt(i)
      }while(offset<file.size);
      body.replaceChildren();compare.disabled=false;
      if(ext==='pdf'||Object.hasOwn(imageTypes,ext)){
        await previewAssets(ext);
        if(current())dispose=visualPreview(bytes,ext,body,tools);
      }else{
        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
        await previewAssets(ext,text);
        if(current())textPreview(text,ext,body,tools)
      }
    }catch(e){if(current())body.replaceChildren(node('p',e.message||'预览失败，请刷新重试。','error'))}
  }
  const editions=state.history?.versions||state.versions;
  const edition=editions?.[old-1];
  const known=old?edition?.experiments?.filter(n=>!edition.archived?.includes(n)):state.experiments;
  if(known?.length){
    outline(known,editions?.length);
    branches.get(exp)?.rows.append(node('div',null,'reader-spin'));
    load(reuse).catch(e=>{if(active())info(e.message,true)})
  }else await load(reuse)
}

function visualPreview(bytes,ext,body,tools){
  let scale=1,page=1,pdf,task,render,disposed=false,serial=0,text=false,url;
  const stage=node('div',null,'preview-visual'),label=node('small'),zoom=node('button','适宽');
  const step=(label,glyph,delta)=>toolButton(label,glyph,()=>{scale=Math.min(5,Math.max(.5,scale+delta));paint()});
  zoom.onclick=()=>{scale=1;paint()};
  const prev=toolButton('上一页','back',()=>{page--;paint()}),next=toolButton('下一页','right',()=>{page++;paint()});
  if(ext==='pdf'){
    prev.disabled=next.disabled=true;
    tools.append(prev,label,next,toolButton('切换文字视图','file',()=>{text=!text;paint()}))
  }
  tools.append(step('缩小','minus',-.25),zoom,step('放大','plus',.25));body.append(stage);
  const fail=e=>{if(!disposed&&e.name!=='RenderingCancelledException')stage.replaceChildren(node('p','无法预览此文件，请使用本地应用打开。','error'))};
  let image;
  async function paint(){
    if(disposed)return;
    zoom.textContent=scale===1?'适宽':Math.round(scale*100)+'%';
    if(image){image.style.width=scale*100+'%';return}
    if(!pdf)return;
    const id=++serial;
    render?.cancel();prev.disabled=page===1;next.disabled=page>=pdf.numPages;
    label.textContent=page+' / '+pdf.numPages;
    try{
      const sheet=await pdf.getPage(page);if(disposed||id!==serial)return;
      if(text){
        const layer=await sheet.getTextContent();
        if(!disposed&&id===serial)stage.replaceChildren(node('pre',layer.items.map(t=>t.str+(t.hasEOL?'\n':' ')).join('')||'此页没有可提取的文字。'));
        return
      }
      const base=sheet.getViewport({scale:1}),w=Math.max(80,stage.clientWidth)*scale;
      const px=Math.min(w*Math.min(devicePixelRatio||1,2)/base.width,Math.sqrt(12000000/(base.width*base.height)),8000/Math.max(base.width,base.height));
      const viewport=sheet.getViewport({scale:px}),canvas=node('canvas');
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);canvas.style.width=w+'px';
      render=sheet.render({canvas,viewport});
      await render.promise;
      if(!disposed&&id===serial){stage.replaceChildren(canvas);sheet.cleanup()}
    }catch(e){if(id===serial)fail(e)}
  }
  const observer=new ResizeObserver(()=>paint());
  if(ext==='pdf'){
    try{
      task=globalThis.pdfjsLib.getDocument({data:bytes,isEvalSupported:false,enableXfa:false,useSystemFonts:true,useWasm:false,isOffscreenCanvasSupported:false});
      task.promise.then(doc=>{if(!disposed){pdf=doc;observer.observe(stage);paint()}}).catch(fail)
    }catch(e){fail(e)}
  }else{
    image=node('img');image.alt='图片预览';image.onerror=fail;
    url=URL.createObjectURL(new Blob([bytes],{type:'image/'+imageTypes[ext]}));
    image.src=url;stage.append(image);paint()
  }
  return ()=>{disposed=true;observer.disconnect();render?.cancel();task?.destroy().catch(()=>{});if(url)URL.revokeObjectURL(url)}
}
function csvRows(text){
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'&&(quoted||!field)){
      if(quoted&&text[i+1]==='"'){field+='"';i++}else quoted=!quoted
    }else if(!quoted&&(c===','||c==='\n'||c==='\r')){
      row.push(field);field='';
      if(c!==','){rows.push(row);row=[];if(c==='\r'&&text[i+1]==='\n')i++}
    }else field+=c
  }
  if(row.length||field||text.endsWith('"'))rows.push([...row,field]);
  return rows
}
function tablePreview(rows,body,tools){
  const header=rows.shift()||[],size=100;
  let filtered=rows,page=0,column=-1,direction=1;
  const table=node('table'),head=table.createTHead().insertRow(),tbody=table.createTBody();
  const search=input('搜索表格'),label=node('small'),prev=toolButton('上一页','back',()=>{page--;draw()}),next=toolButton('下一页','right',()=>{page++;draw()});
  function draw(){
    const start=page*size;
    label.textContent=filtered.length?(start+1)+'–'+Math.min(filtered.length,start+size)+' / '+filtered.length:'0';
    prev.disabled=!page;next.disabled=start+size>=filtered.length;
    tbody.replaceChildren();
    for(const data of filtered.slice(start,start+size)){
      const row=tbody.insertRow();
      for(const cell of data)row.insertCell().textContent=cell
    }
    body.scrollTop=0
  }
  function update(){
    const q=search.value.toLocaleLowerCase();
    filtered=q?rows.filter(r=>r.some(c=>c.toLocaleLowerCase().includes(q))):rows.slice();
    if(column!==-1){
      const collator=new Intl.Collator(undefined,{numeric:true});
      filtered.sort((a,b)=>{
        const x=a[column]??'',y=b[column]??'';
        return direction*(x&&y&&Number.isFinite(+x)&&Number.isFinite(+y)?+x-+y:collator.compare(x,y))
      })
    }
    page=0;draw()
  }
  header.forEach((h,i)=>{
    const th=node('th'),b=node('button',h||'#'+(i+1));b.title='点击排序';
    b.onclick=()=>{
      direction=column===i?-direction:1;column=i;
      for(const cell of head.cells)cell.removeAttribute('aria-sort');
      th.setAttribute('aria-sort',direction===1?'ascending':'descending');update()
    };
    th.append(b);head.append(th)
  });
  search.type='search';search.oninput=update;tools.append(search,prev,label,next);
  body.append(table);draw()
}
// Render only text and known Markdown nodes. Never evaluate HTML or load remote assets.
function markdown(text){
  const article=node('article');
  function fill(parent,tokens){
    for(const t of tokens||[]){
      if(t.type==='space')continue;
      if(t.type==='br'||t.type==='hr'){parent.append(node(t.type));continue}
      if(t.type==='table'){
        const table=node('table');
        for(const [i,cells] of [t.header,...t.rows].entries()){
          const tr=table.insertRow();
          for(const cell of cells){const td=node(i?'td':'th');fill(td,cell.tokens);tr.append(td)}
        }
        articleTable(parent,table);continue
      }
      if(t.type==='list'){
        const list=node(t.ordered?'ol':'ul');if(t.ordered)list.start=t.start;
        for(const item of t.items){const li=node('li');fill(li,item.tokens);list.append(li)}
        parent.append(list);continue
      }
      const tag=t.type==='heading'?'h'+t.depth:
        ({paragraph:'p',strong:'strong',em:'em',del:'del',blockquote:'blockquote',codespan:'code',code:'pre',link:'span'})[t.type];
      const el=tag?node(tag):parent;
      if(t.tokens)fill(el,t.tokens);else el.append(document.createTextNode(t.text??t.raw??''));
      if(t.type==='link'){el.title=t.href;el.className='md-link'}
      if(el!==parent)parent.append(el)
    }
  }
  function articleTable(parent,table){const wrap=node('div',null,'md-table');wrap.append(table);parent.append(wrap)}
  fill(article,marked.lexer(text));return article
}
function textPreview(text,ext,body,tools){
  let raw=false;
  const toggle=node('button','原文','source-toggle');
  function draw(){
    body.replaceChildren();tools.replaceChildren();
    toggle.textContent=raw?'预览':'原文';
    if(['md','csv','json','jsonl'].includes(ext))tools.append(toggle);
    if(!raw){
      try{
        if(ext==='md'){body.append(plainPaper(text));return}
        if(ext==='csv'){tablePreview(csvRows(text),body,tools);return}
        if(ext==='json'){body.append(node('pre',JSON.stringify(JSON.parse(text),null,2)));return}
        if(ext==='jsonl'){
          const objects=text.split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s));
          const records=objects.map(obj=>obj&&typeof obj==='object'&&!Array.isArray(obj)?obj:{value:obj});
          const keys=[...new Set(records.flatMap(o=>Object.keys(o)))];
          if(keys.length<=150&&keys.length*records.length<1000000){
            tablePreview([keys,...records.map(o=>keys.map(k=>!Object.hasOwn(o,k)?'':typeof o[k]==='string'?o[k]:JSON.stringify(o[k])))],body,tools);return
          }
        }
      }catch{body.append(node('p','无法解析格式，以下为原文。'))}
    }
    body.append(node('pre',text))
  }
  toggle.onclick=()=>{raw=!raw;draw()};draw()
}
