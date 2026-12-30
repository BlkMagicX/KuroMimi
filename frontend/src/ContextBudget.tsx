import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { useFocus } from './focus';
import type { HostBridge, ChatItem, SnapshotBudget } from './types';

const colors = ['#f36395', '#6566ce', '#aa9be6', '#22b499', '#b7bfd2', '#808698'];
const labels = ['主线问题', '直接上游', '更早上游', '当前实验', '按需索引'];
const directory = ['研究目标', '演进记录', '已纳入实验', '按需索引'];
const fmt = (n: number) => n.toLocaleString('en-US');
const sum = (arr: number[]) => arr.reduce((a, b) => a + b, 0);

function segments(values: number[], limit: number, titles: string[]) {
  return <span class="km-budget-bar" aria-hidden="true">
    {values.map((value, i) => value > 0 && <i title={titles[i] + ' · ' + fmt(value) + (limit === 100 ? '%' : ' 字符')}
      style={{width: value * 100 / limit + '%', background: colors[i]}} />)}
  </span>;
}
function meter(b: SnapshotBudget) {
  const main = b.kind === 'mainline';
  const names = main ? directory : labels;
  return segments([...b.sizes, ...(main ? [0] : []), b.used - sum(b.sizes)], b.limit,
    [...names, ...(main ? [''] : []), '结构开销']);
}
function expansion(b: SnapshotBudget) {
  const reason = {mainline:'主线资料', upstream:'直接上游', ancestors:'更早上游', current:'当前实验', catalog:'按需索引'};
  const grows = b.base != null && b.limit > b.base;
  const fullGrows = b.totalBase != null && b.totalLimit != null && b.totalLimit > b.totalBase;
  if (b.hostLimited) return <div class="km-budget-growth"><small>按宿主剩余容量缩减本次交付，预留后续对话和工具空间。</small></div>;
  if (!grows && !fullGrows) return null;
  return <div class="km-budget-growth">
    {grows && <small>{b.kind==='mainline'?'主线目录':b.cause?reason[b.cause]+'较长，预算':'预算'}已扩容至 {fmt(b.limit)} 字符（默认 {fmt(b.base!)}）</small>}
    {fullGrows && <small>主线资料较长，完整快照已扩容至 {fmt(b.totalLimit!)} 字符（默认 {fmt(b.totalBase!)}）</small>}
  </div>;
}

function details(b: SnapshotBudget) {
  const main = b.kind === 'mainline';
  const names = main ? directory : labels;
  const extra = b.used - sum(b.sizes);
  const directions = names.filter((_,i) => (b.priority?.[i] ?? 0) > (b.weights?.[i] ?? 0));
  return <div class="km-budget-details">
    {main ? <div class="km-budget-line"><strong>完整快照</strong>
      <span>{fmt(b.total!)} / {fmt(b.totalLimit!)} 字符</span></div>
      : <><strong>起始预算配比</strong>{segments(b.weights!,100,labels)}</>}
    {expansion(b)}
    <div class="km-budget-grid">
      <span>{main ? '目录构成' : '资料来源'}</span>
      {main ? <span/> : <span>起始</span>}<span>{main ? '占上限' : '再分配'}</span><span>已用字符</span>
      {names.map((name,i) => {
        const value = b.sizes[i], diff = value - (b.first?.[i] ?? value);
        return <><span><i style={{background:colors[i]}}/>{name}</span>
          <span>{main ? '' : b.weights![i] + '%'}</span>
          <span>{main ? (100*value/b.limit).toFixed(1)+'%' : diff ? (diff>0?'+':'')+fmt(diff) : '—'}</span>
          <b>{fmt(value)}</b></>;
      })}
    </div>
    <div class="km-budget-line"><span>结构开销 {fmt(extra)}</span><span>剩余 {fmt(b.limit-b.used)} 字符</span></div>
    {main && b.experiments && <div class="km-budget-line">
      <span>已纳入实验（含历史）</span>
      <span>已载入 {b.experiments.loaded} · 部分载入 {b.experiments.partial} · 按需读取 {b.experiments.onDemand}</span>
    </div>}
    {main && <small>完整快照已包含上方的 L0 目录。</small>}
    {!!directions.length && <small>回收的额度优先补充{directions.join('、')}。</small>}
    {b.deferred && <small>部分内容已精简，可按需续读。</small>}
    {!!b.at && <small>交付时间　{new Date(b.at*1000).toLocaleString('zh-CN',{hour12:false})}</small>}
  </div>;
}

// Previews are disposable. Receipts always belong to the selected binding and client.
export function ContextBudget(props:{bridge: HostBridge; chats:ChatItem[]; version:number; experiment?:string; revision:string; expanded:boolean; toggle:()=>void}) {
  const focus = useFocus();
  const [preview,setPreview]=createSignal<SnapshotBudget | null>();
  const [retry,refresh]=createSignal(0);
  const selection=createMemo(()=>{
    const d=focus.dialog();
    if (!d) return;
    const scope=props.experiment ?? '@mainline-'+props.version;
    const chat=props.chats.find(c=>c.binding===d.id && c.experiment===scope && (c.edition==null || c.edition===props.version));
    if (!chat) return;
    const rows=Object.entries(chat.agents??{}).filter(([client])=>!d.agent || d.agent===client)
      .sort((a,b)=>(b[1].budget?.seq??0)-(a[1].budget?.seq??0));
    return {client:d.agent ?? rows[0]?.[0],budget:rows[0]?.[1].budget};
  });
  createEffect(()=>{
    retry();
    const host=props.bridge.getState(), version=String(props.version), experiment=props.experiment;
    const id=host.id, revision=props.revision;
    setPreview(undefined);
    if(selection())return;
    let live=true;
    const timer=setTimeout(async()=>{
      try{
        const data=await props.bridge.call('context_budget',{id,version,...(experiment?{experiment}:{})});
        if(live && host===props.bridge.getState() && revision===props.revision)
          setPreview(data?.kind===(experiment?'experiment':'mainline') && Array.isArray(data.sizes) ? data : null);
      }catch{if(live)setPreview(null);}
    },180);
    onCleanup(()=>{live=false;clearTimeout(timer);});
  });
  const budget=()=>selection()?selection()?.budget:preview();
  const label=()=>{
    const s=selection();
    const name=s?.client==='antigravity'?'Antigravity':s?.client==='codex'?'Codex':'';
    return (s ? (name+' 已交付').trim() : '预计用量')+(props.experiment?'':' · L0');
  };
  return <div class="km-budget">
    <Show when={budget()} keyed fallback={<div class="km-budget-line">
      {selection() ? <span>暂无该客户端的快照交付记录</span> :
        preview()===null ? <button class="km-btn-subtle" onClick={()=>refresh(n=>n+1)}>预算暂不可用 · 重试</button> : <span>正在估算上下文…</span>}
    </div>}>
      {b=><><button type="button" class="km-budget-toggle" aria-expanded={props.expanded} onClick={props.toggle}
        title="启动快照按序列化字符计量，不含宿主对话历史和后续按需查询">
        <span>{label()}</span>{meter(b)}<span>{fmt(b.used)} / {fmt(b.limit)} 字符</span>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="M2 4l4 4 4-4"/></svg>
      </button>{props.expanded && details(b)}</>}
    </Show>
  </div>;
}
