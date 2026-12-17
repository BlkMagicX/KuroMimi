"use strict";
// All actions stay scoped to the experiment row. Notes come directly from the user.
const chatName=(name,note)=>'KuroMimi-'+name.replace(/^@mainline-/,'主线')+'-'+note;
function chatPrompt(existing,remove,which=''){
  const dlg=node('dialog',null,'chat-dialog'),form=node('form');
  const theory=existing?.startsWith('@mainline-');
  const title=remove?'删除对话？':theory?'新建主线对话':existing?'新建对话':'新建实验';
  dlg.setAttribute('aria-label',title);
  const name=input('实验名称',existing||''),note=input('自定义注释 · 本次要解决的问题'),check=input('输入完整对话名');
  name.maxLength=80;note.maxLength=80;
  for(const el of [name,note,check]){el.autocomplete='off';el.spellcheck=false}
  const cancel=node('button','取消'),ok=node('button',remove?'删除':'创建并打开',remove?'accent danger':'accent');
  cancel.type='button';cancel.onclick=()=>dlg.close();
  form.append(node('h3',title));
  if(remove){
    form.append(node('p','将同时删除 '+clientName+' 中的对话。实验文件和运行中的任务不受影响。'),
      node('strong',remove,'chat-delete-title'),check);
    if(which)check.before(node('small',which));
  }else{
    const fields=node('div',null,'chat-fields');
    if(!existing)fields.append(name);
    fields.append(note);
    form.append(fields);
    if(theory)form.append(node('p','用于梳理思路、数学推导和建立直觉。只能引用已有成果，运行实验请前往实验栏。'))
  }
  const update=()=>{
    ok.disabled=remove?check.value!==remove:!name.value.trim()||!note.value.trim();
  };
  form.oninput=update;update();
  form.append(row(cancel,ok));dlg.append(form);document.querySelector('main').append(dlg);
  dlg.showModal();(remove?check:existing?note:name).focus();
  return new Promise(done=>{
    form.onsubmit=e=>{e.preventDefault();if(!ok.disabled)dlg.close('ok')};
    dlg.onclose=()=>{dlg.remove();done(dlg.returnValue==='ok'?{experiment:name.value.trim(),note:note.value.trim()}:null)}
  })
}
async function chatCommit(action,scope,extra){
  const receipt=await call('chat_prepare',{...scope,...extra,action});
  const confirm=chatName(scope.experiment,scope.note);
  if(receipt.title!==confirm)throw Error('名称不一致，请重新打开实验。');
  return call('chat_confirm',{...scope,ticket:receipt.ticket,confirm})
}
async function chatResult(result,scope,binding){
  if(result.unavailable)return refreshChats(true);
  if(result.mismatch){
    if(!binding)throw Error('对话名称异常，请重新打开此对话核对。');
    if(await ask('恢复原对话名称？',clientName+' 中的名称已变化。仅恢复为「'+result.title+'」。')){
      result=await chatCommit('restore',scope,{binding});
      if(result.unavailable)return refreshChats(true);
      if(result.mismatch)throw Error('暂时无法恢复名称。')
    }else return
  }
  if(agy){
    if(result.cited){
      const name=result.path?.split('/').pop()||result.path||'成果';
      info('已引用 '+name+'，将在主线对话下一轮自动注入（只读证据）。');
      if(AgyHost.canUpdateContext&&result.contextText){
        AgyHost.updateContext('KuroMimi 引用 · '+name,result.contextText).catch(()=>{});
      }
      return
    }
    if(result.serviceCreated===false&&result.initialContext&&result.binding){
      if(AgyHost.canSendMessage){
        const resp=await AgyHost.sendMessage(result.initialContext,{newConversation:true});
        const cid=resp?._meta?.['com.google.antigravity/message']?.conversationId;
        if(cid){
          await call('chat_bind',{binding:result.binding,conversationId:cid},false);
          await refreshChats(true);
          info('已在 Antigravity 中创建并绑定对话「'+result.title+'」。');
          return
        }
      }
      info('「'+result.title+'」尚未绑定 Antigravity 会话。请在对话侧边栏打开 KuroMimi 自动创建，或复制绑定上下文粘贴到新对话。');
      const copyCtx=btn('复制绑定上下文',async()=>{
        const ok=await AgyHost.copyText(result.initialContext);
        info(ok?'已复制绑定上下文，可粘贴到新对话。':'复制失败，请手动查看本地 AGENTS.md。',!ok);
      });
      $('notice').append(copyCtx);
      return
    }
    if(result.conversationId){
      info('对话「'+result.title+'」已就绪，请在 Antigravity 左侧栏切换。');
      if(result.agyCommand){
        $('notice').append(btn('复制 CLI 恢复命令',async()=>{
          const ok=await AgyHost.copyText(result.agyCommand);
          info(ok?'已复制：'+result.agyCommand:'复制失败。',!ok);
        }));
      }
      if(AgyHost.canUpdateContext&&result.contextText){
        $('notice').append(btn('附带绑定上下文',async()=>{
          const ok=await AgyHost.updateContext('KuroMimi · '+result.title,result.contextText);
          info(ok?'已将绑定上下文附带到下一条消息。':'当前视图不支持附带上下文。',!ok);
        }));
      }
    }else if(result.opened===false){
      info('对话已保留，请在 Antigravity 中新建或检查对话后重试。',true);
    }
    return
  }
  if(result.opened===false)info('对话已保留，请检查 Codex 桌面端后重新打开。',true)
  else if(result.indexed===false)info('对话已创建。当前 Codex 未将空对话列入项目，首次发言后再查看侧栏。')
}
// Recheck only local thread metadata when returning from the Codex sidebar.
// Never repaint an unchanged list or replace a different workspace's view.
let checkingChats=null;
async function refreshChats(force=false){
  const view=visibleChats,current=state;
  const active=()=>view&&view===visibleChats&&state===current&&
    document.querySelector(view.theory?'nav [data-page="Explore"].active':'nav [data-page="Overview"].active')&&!document.hidden;
  if(!active()||(!force&&(locked||checkingChats||switcher.open||document.querySelector(".exp-actions:popover-open"))))return;
  const request=call('chat_list');
  checkingChats=request;
  try{
    const {chats,pins}=await request;
    if(!active()||checkingChats!==request||(!force&&locked)||!Array.isArray(chats))return;
    if(JSON.stringify(view.chats)!==JSON.stringify(chats)||JSON.stringify(state.pins)!==JSON.stringify(pins)){
      invalidatePages();state.pins=pins;
      if(view.theory)paintTheory(chats);else renderOverview(view.list,chats,state.experiment)
    }
  }catch(error){
    if(force)throw error
  }finally{
    if(checkingChats===request)checkingChats=null
  }
}
window.addEventListener('focus',()=>refreshChats());
document.addEventListener('visibilitychange',()=>refreshChats());
document.addEventListener('pointerenter',()=>refreshChats());
async function createChat(existing){
  const scope=await chatPrompt(existing);
  if(!scope)return;
  let result;
  try{
    result=await chatCommit(existing?'add':'new',scope,{environment:state.environment})
  }catch(error){
    // If Codex failed after the directory was created the user can retry there.
    if(!existing?.startsWith('@mainline-'))await overview(scope.experiment);
    throw error
  }
  if(!existing)checks.delete(state);
  if(existing?.startsWith('@mainline-'))await refreshChats(true);else await overview(scope.experiment);
  await chatResult(result,scope)
}
// Use one state change for pointer, keyboard and sibling collapse. CSS handles
// reversal in flight, and inert keeps collapsed actions out of the tab order.
function foldExperiment(toggle,on){
  const fold=document.getElementById(toggle.getAttribute('aria-controls'));
  if(!on&&fold.contains(document.activeElement))toggle.focus({preventScroll:true});
  toggle.setAttribute('aria-expanded',String(on));
  fold.inert=!on
}
function experimentRow(name,chats,expanded){
  const toggle=node('button',null,'exp-toggle');
  toggle.title=name+' · 管理对话';
  toggle.append(icon('down'),icon('folder'),node('span',name));
  if(isPinned('experiment',name))toggle.append(icon('pin'));
  if(chats.length)toggle.append(node('small',chats.length+' 条对话'));
  const fold=node('div',null,'chat-fold'),detail=node('div',null,'chat-list');
  fold.id='experiment-chats-'+content.childElementCount;
  fold.append(detail);
  fold.inert=!expanded;
  toggle.setAttribute('aria-controls',fold.id);
  toggle.setAttribute('aria-expanded',String(expanded));
  toggle.onclick=()=>{
    if(locked)return;
    const on=fold.inert;
    const previous=content.querySelector('.exp-toggle[aria-expanded=true]');
    if(previous&&previous!==toggle)foldExperiment(previous,false);
    foldExperiment(toggle,on);
    selectExperiment(on?name:'');
    if(on)refreshChats()
  };
  const line=row(toggle);line.className='line experiment';
  // Restoring an archive can make identically named chats visible together.
  // Bind actions to the immutable ID. The relative label is display-only.
  chatRows(detail,name,chats);
  add(line,fold);return line
}
function chatRows(detail,name,chats){
  const counts=new Map(),seen=new Map();
  for(const {note} of chats)counts.set(note,(counts.get(note)||0)+1);
  for(const {note,binding,environment,state:status,title:original} of ordered(chats,'chat',x=>x.binding)){
    const scope={experiment:name,note},title=original||chatName(name,note);
    const rank=(seen.get(note)||0)+1;
    seen.set(note,rank);
    const which=counts.get(note)>1?(rank===1?'最新':'较早'+(counts.get(note)>2?' · '+(rank-1):'')):'';
    const label=which?title+'（'+which+'）':title;
    const open=btn('',async()=>{
      const result=await call('chat_open',{...scope,binding});
      await chatResult(result,scope,binding)
    });
    // The parent already names the experiment. Keep the canonical title for identity and confirmation.
    open.append(node('span',note));
    if(which)open.append(node('small',which));
    open.setAttribute('aria-label','打开对话 '+label);
    open.title=label+' · '+environment;
    if(status==='pending')open.append(node('small','核对'));
    if(isPinned('chat',binding))open.append(icon('pin'));
    const del=moreButton('管理对话 '+label,entry=>{
      entry('重命名','pencil',async()=>{
        const target=await renamePrompt('重命名对话',note,'只修改自定义注释，'+clientName+' 中的对话名称会同步更新。');
        if(!target)return;
        const result=await chatCommit('rename',scope,{binding,target});
        if(result.renamed)await refreshChats(true);else await chatResult(result,scope,binding)
      });
      pinEntry(entry,name,binding);
      if(name.startsWith('@mainline-'))entry('引用实验成果','file',()=>citeResult(scope,binding));
      entry('归档对话','archive',async()=>{
        if(!await ask('归档「'+note+'」？','可在 '+clientName+' 的已归档对话中恢复。实验文件不受影响。'))return;
        const result=await chatCommit('archive',scope,{binding});
        if(result.archived)await refreshChats(true);else await chatResult(result,scope,binding)
      });
      entry('删除对话','trash',async()=>{
        if(!await chatPrompt(name,title,which))return;
        const result=await chatCommit('delete',scope,{binding});
        if(result.deleted)await refreshChats(true);else await chatResult(result,scope,binding)
      }).className='permanent'
    });
    const entry=row(open,del);entry.className='chat-entry';detail.append(entry)
  }
  detail.append(btn('新建对话',()=>createChat(name),false,'plus'));
}
