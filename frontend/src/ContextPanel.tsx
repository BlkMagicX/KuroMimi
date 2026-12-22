import { FileChoice } from './FileChoice';
import { controlIcon } from './controls';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { useFocus } from './focus';
import type { ExploreState, ChatItem, HostBridge, SelectedNode, Claim, ContextReference, LeafMeta } from './types';

type Entry = { name:string; version:number; leaf:LeafMeta };
const status:Record<string,string>={unavailable:'归属或纳入状态已变化',changed:'内容已变化',missing:'文件缺失',unverified:'待校验',verified:'已核验',unchanged:'已绑定'};
const empty=():Claim=>({statement:'', conditions:'', limitations:'',evidenceRefs:[]});

const sourceKey = (name:string,path:string) => path.startsWith('outputs/'+name+'/')
  ? path.slice(name.length+9) : '/'+path;
const sourcePath = (name:string,key:string) => key.startsWith('/outputs/') ? key.slice(1) : 'outputs/'+name+'/'+key;
const raw = (path:string) => path.split('/').slice(2).some(x=>x.toLowerCase()==='raw');

function ClaimFiles(p:{claim:Claim;leaf:LeafMeta;name:string}) {
  const [refs, update] = createSignal(p.claim.evidenceRefs);
  const set = (items: Claim['evidenceRefs']) => {
    p.claim.evidenceRefs = items;
    update(items);
  };
  const available = () => p.leaf.evidence.flatMap(path => {
    const file = sourceKey(p.name,path);
    const state = p.leaf.evidenceState?.[path];
    if (refs().some(ref => ref.file === file)) return [];
    const disabled = !state?.revision || !['verified','unchanged'].includes(state.status);
    return [{path, label:file + (disabled ? ' · 请重新绑定' : ''), disabled}];
  });
  return <>
    {available().length > 0 && <FileChoice title="为结论添加证据" files={available()} onPick={path => {
      const state = p.leaf.evidenceState?.[path];
      if (!state?.revision || !['verified','unchanged'].includes(state.status)) return;
      set([...refs(), {file:sourceKey(p.name,path), revision:state.revision, locator:''}]);
    }} />}
    <For each={refs()}>{ref => <div>
      <div class="km-editor-actions"><span>{controlIcon('file')} {ref.file}</span>
        <button type="button" aria-label={'移除引用 ' + ref.file} class="km-icon-btn"
          onClick={() => set(refs().filter(r => r !== ref))}>{controlIcon('close')}</button>
      </div>
      <input aria-label="原文位置" placeholder="例如 L2-8、#标题、p3、rows:1-8 cols:a,b"
        value={ref.locator} onInput={e => ref.locator=e.currentTarget.value} />
    </div>}</For>
  </>;
}

function KnowledgeCard(p:{entry:Entry; bridge:HostBridge; data:ExploreState; editable:boolean; reload:()=>Promise<void>; preview:(file:string,locator?:string)=>void}){
  const leaf=p.entry.leaf;
  const saved=leaf.knowledge || leaf.reviewCard;
  const content=(text:string)=>{
    const el=document.createElement('div');
    el.className='km-card-text';el.textContent=text;
    if(text)void p.bridge.renderKnowledge?.(el,text);
    return el;
  };
  const [draft,edit]=createSignal<Claim[]>();
  const [busy,setBusy]=createSignal(false);
  const [error,setError]=createSignal('');
  const save=async()=>{
    if (busy()) return;
    setBusy(true);
    try{
      await p.bridge.call('explore_leaf_save',{id:p.bridge.getState().id,experiment:p.entry.name,
        revision:p.data.revision,sourceRevision:leaf.sourceRevision,knowledge:JSON.stringify(draft())});
      edit(undefined);await p.reload();
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  };
  const rel=(path:string)=>sourceKey(p.entry.name,path);
  const [offset,move]=createSignal(0);
  const pageSize=24;
  const total=()=>draft()?.length ?? leaf.knowledge?.claims.length ?? 0;
  const start=()=>Math.min(offset(),Math.floor(Math.max(0,total()-1)/pageSize)*pageSize);
  return <section class="km-knowledge">
    <header><strong>知识卡</strong>
    {p.editable && p.data.conclusions[p.entry.name]?.trim() && leaf.sourceRevision && !draft() &&
      <button class="km-btn-subtle" onClick={()=>edit(saved?.claims.length?JSON.parse(JSON.stringify(saved.claims)):[empty()])}>整理结论</button>}</header>
    {!leaf.included && <small>知识卡仅本设备可见，纳入后共享。</small>}
    <Show when={total()>pageSize}><div class="km-editor-actions">
      <button disabled={!start()} onClick={()=>move(start()-pageSize)}>上一页</button>
      <small>{start()+1}–{Math.min(total(),start()+pageSize)} / {total()} 条</small>
      <button disabled={start()+pageSize>=total()} onClick={()=>move(start()+pageSize)}>下一页</button>
    </div></Show>
    <Show when={!draft()} fallback={<>
      <For each={draft()?.slice(start(),start()+pageSize)}>{(claim,index)=><fieldset>
        <legend>结论 {start()+index()+1}</legend>
        <For each={['statement','conditions','limitations'] as const}>{key=>
          <label>{{statement:'核心结论',conditions:'成立条件',limitations:'局限与反例'}[key]}
          <textarea rows={2} value={claim[key]} onInput={e=>claim[key]=e.currentTarget.value} /></label>
        }</For>
        <ClaimFiles claim={claim} leaf={leaf} name={p.entry.name} />
        <button class="km-btn-subtle" onClick={()=>edit(draft()!.filter(x=>x!==claim))}>移除此条</button>
      </fieldset>}</For>
      <small>定位可用 L2-8、#标题或锚点、eq:标签、p3、rows:1-8 cols:a,b、/字段、L2/字段、region:10,20,50,30（百分比）。</small>
      <small>保存不会改变主线纳入状态。</small>
      <div class="km-context-actions">
        <button onClick={()=>{move(Math.floor(total()/pageSize)*pageSize);edit([...(draft()||[]),empty()])}}>添加结论</button>
        <button onClick={()=>{edit(undefined);setError('')}}>取消</button>
        <button class="accent" disabled={busy()} onClick={save}>确认保存</button>
      </div>
      {error() && <p role="alert">{error()}</p>}
    </>}>
    {leaf.needsReview && <p role="status">来源已变更，知识卡待复核。</p>}
    {content(leaf.hypothesis||'实验目的未记录')}
    <For each={leaf.knowledge?.claims.slice(start(),start()+pageSize)} fallback={content(leaf.summary||p.data.conclusions[p.entry.name]||'结论未记录')}>{claim=>
      <article>{content(claim.statement)}
      {content('成立条件　'+(claim.conditions||'未记录'))}{content('局限与反例　'+(claim.limitations||'未记录'))}
      <For each={claim.evidenceRefs}>{r=><button class="km-source-item" disabled={raw(sourcePath(p.entry.name,r.file))} onClick={()=>p.preview(sourcePath(p.entry.name,r.file),r.locator)}>
        {r.file}　{r.locator||(raw(sourcePath(p.entry.name,r.file))?'仅索引':'全文')}</button>}</For></article>
    }</For>
    <For each={leaf.evidence}>{path=><button class="km-source-item" title={leaf.evidenceState?.[path]?.revision}
      disabled={raw(path)||['missing','unavailable'].includes(leaf.evidenceState?.[path]?.status||'')} onClick={()=>p.preview(path)}>
      {rel(path)} {raw(path)&&' · 仅索引'} <small>{status[leaf.evidenceState?.[path]?.status||'unverified']}</small></button>}</For>
    </Show>
  </section>
}

export function ContextPanel(p:{data:ExploreState;version:number;chats:ChatItem[];name?:string;bridge:HostBridge;editable?:boolean;
  onSelect:(n:SelectedNode)=>void;reload:()=>Promise<void>;preview:(file:string,locator?:string)=>void}){
  const f=useFocus(), [q,query]=createSignal(''),[page,showPage]=createSignal(1),[only,filter]=createSignal(false);
  const entries=new Map<string,Entry>();
  for(const row of p.data.versions){
    if(row.version>p.version)continue;
    const group=row.version===p.data.versions.length?p.data:row;
    const archived=new Set(group.archived);
    for(const name of group.experiments){
      const leaf=p.data.leaves[name];
      if(leaf && !archived.has(name) && leaf.verdict!=='pruned' && (row.version===p.version || leaf.included && p.data.conclusions[name]?.trim()))
        entries.set(name,{name,version:row.version,leaf});
    }
  }
  const eligible=[...entries.values()].filter(e=>e.leaf.included && p.data.conclusions[e.name]?.trim());
  const limit=p.data.contextLimits?.[p.version];
  const planned=new Set((p.name && limit?.byFocus[p.name])||limit?.sources||eligible.map(e=>e.name));
  const included=(n:string)=>n===p.name||planned.has(n);
  const directory=eligible.filter(e=>!included(e.name));
  const results=createMemo(()=> (only()?directory:eligible).filter(e=>
    [e.name,'主线 '+e.version,e.leaf.hypothesis,e.leaf.summary,...(e.leaf.evidence||[])].join(' ').toLowerCase().includes(q().trim().toLowerCase())));
  const chat=()=>p.chats.find(c=>c.binding===f.dialog()?.id);
  const receipts=createMemo(()=>{
    const a=f.dialog()?.agent;
    const rows:{agent:string;ref:ContextReference;name?:string}[]=[];
    for(const [agent,log] of Object.entries(chat()?.agents||{})){
      if(a && a!==agent)continue;
      for(const ref of (a?log.latest:log.current)){
        const src=ref.source;
        const name=src.startsWith('e:')?src.slice(2):src.startsWith('f:outputs/')?src.split('/')[1]:undefined;
        if(name && !entries.has(name))continue;
        if(src.startsWith('v:') && Number(src.slice(2))>p.version)continue;
        if(f.source() && f.source()!==src && 'e:'+name!==f.source())continue;
        rows.push({agent,ref,name});
      }
    }
    return rows;
  });
  let box!:HTMLDetailsElement;
  createEffect(()=>{if(f.dialog()){box.open=true;if(f.source())queueMicrotask(()=>box.scrollIntoView({block:'nearest'}));}});
  return <details class="km-context" ref={box}>
    <summary>{chat()?'已交付 · '+chat()!.note:'上下文'}<small>{chat()?receipts().length+' 条':'可检索 '+eligible.length}</small></summary>
    <Show when={chat()} fallback={<>
      {p.name && entries.get(p.name) && <KnowledgeCard entry={entries.get(p.name)!} bridge={p.bridge} editable={!!p.editable} data={p.data} reload={p.reload} preview={p.preview}/>}
      <header><strong>拟交付 · 已纳入实验</strong><small>仅目录 {directory.length}</small></header>
      <input type="search" placeholder="搜索名称、主线、目的或文件" aria-label="搜索上下文" onInput={e=>{query(e.currentTarget.value);showPage(1)}}/>
      <label class="km-check-evidence"><input type="checkbox" checked={only()} onChange={e=>{filter(e.currentTarget.checked);showPage(1)}}/>只看未装入的条目</label>
      <For each={results().slice(0,page()*20)} fallback={<small>没有符合条件的实验</small>}>{e=>
        <button class="km-source-item" onClick={()=>p.onSelect({kind:'leaf',experiment:e.name,version:e.version})}>
          <span>主线 {e.version}　{e.name}</span><small>{e.name===p.name?'当前实验':e.leaf.needsReview?'待复核':included(e.name)?'拟交付':!e.leaf.summary && !e.leaf.knowledge?.claims.length?'待摘要':'预算不足'}</small></button>
      }</For>
      {results().length>page()*20 && <button onClick={()=>showPage(page()+1)}>继续查看</button>}
    </>}>
      <header><small>{f.dialog()?.agent?'最近一次交付':'各端当前记录'} · {new Set(receipts().filter(r=>r.ref.source.startsWith('f:')).map(r=>r.ref.source)).size} 份文件</small>
      {f.source() && <button onClick={()=>f.inspect('')}>全部来源</button>}</header>
      <For each={receipts()} fallback={<small>没有可见的交付记录</small>}>{({ref,agent,name})=>{
        const src=ref.source,path=src.startsWith('f:')?src.slice(2):'';
        const entry=name?entries.get(name):undefined;
        const title=path||name||(src==='goal'?'研究目标':'主线 '+src.slice(2));
        const file=entry?.leaf.evidenceState?.[path];
        const changed=file && (['changed','missing'].includes(file.status)||ref.version?.length===64 && file.revision!==ref.version);
        const jump=()=>{
          if(entry){p.onSelect({kind:'leaf',experiment:entry.name,version:entry.version});
            if(path && file?.status!=='missing')f.show({name:entry.name,path});}
          else p.onSelect(src==='goal'?{kind:'goal'}:{kind:'mainline',version:Number(src.slice(2))});
        };
        return <button class="km-source-item km-delivery" classList={{manual:ref.kind==='manual'}} onClick={jump}>
          <strong>{title}</strong>
          <small>{agent==='codex'?'Codex':'Antigravity'} · {ref.kind==='auto'?'自动交付':ref.events?.length?ref.events.map(e=>(e.origin==='user'?'用户引用':'Agent 读取')+' · '+e.range).join(' / '):'历史主动获取'}</small>
          {changed && <small>{file?.status==='missing'?'文件缺失':'证据已变更 · 查看当前版本'}</small>}
          {ref.version && <small title={ref.version}>{ref.version.length===64?'修订 '+ref.version.slice(0,12):ref.version.startsWith('{')?'主线文档':'来源 '+ref.version.slice(0,12)}</small>}
        </button>
      }}</For>
    </Show>
  </details>
}
