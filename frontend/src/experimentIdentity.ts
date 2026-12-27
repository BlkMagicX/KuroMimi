import type { ExploreState } from './types';

// A frozen directory may still have writers. Reuse the label, never that path.
export function experimentKey(label: string, versions: {experiments?:string[]}[] = []) {
  const frozen = versions.slice(0, -1).some(v =>
    v.experiments?.some(n => n.toLowerCase() === label.toLowerCase()));
  return frozen ? label + '--KM' + versions.length : label;
}

export const continuationOptions = [
  ['purpose', '实验目的'], ['code', '实验代码与配置'], ['history', '历史对话与上下文引用'],
  ['references', '历史结论与关键证据引用'], ['models', '模型与检查点'], ['outputs', '已有实验输出'],
] as const;

export function displayExperiment(data: ExploreState, name: string, version: number) {
  const label = data.leaves?.[name]?.displayName;
  if (label) return label;
  const plain = name.replace(/--KM[0-9]+$/, '');
  return experimentKey(plain, data.versions.slice(0, version)) === name ? plain : name;
}

export function continuationPlan(data: ExploreState, experiment: string, version: number, advancing: boolean,
                                 label = displayExperiment(data, experiment, version)) {
  const versions = advancing ? [...data.versions.slice(0,-1), {experiments:data.experiments}, {}] : data.versions;
  const target = experimentKey(label, versions);
  return {experiment, version, label, target, purpose:true, code:true, history:true, references:true,
    models:false, outputs:false, sources:[] as string[]};
}

export const progressOptions = [
  ['code', '实验代码与配置'], ['environment', 'Python 环境'],
  ['models', '模型与检查点'], ['outputs', '已有实验输出'],
] as const;

export function progressBasis(data: ExploreState, name: string) {
  const leaf = data.leaves?.[name];
  const summary = leaf?.summary?.trim() || data.conclusions?.[name]?.trim().split(/\r?\n/).find(Boolean);
  const excerpt = (text: string) => {
    const chars = Array.from(text);
    return chars.length > 180 ? chars.slice(0, 180).join('') + '…' : text;
  };
  return [
    leaf?.hypothesis?.trim() && '上游问题 · ' + excerpt(leaf.hypothesis.trim()),
    summary && '上游结论 · ' + excerpt(summary),
  ].filter(Boolean).join('\n');
}

export function relatives(data: ExploreState, name: string) {
  const row = data.leaves?.[name];
  const link = row?.continuation;
  const result: {name:string; version:number; prior:boolean}[] = [];
  if (link && data.leaves[link.source]?.experimentId === row.continuedFrom)
    result.push({name:link.source,version:link.version,prior:true});
  if (row?.experimentId) for (const v of data.versions) {
    for (const child of v.version===data.versions.length ? data.experiments : (v.experiments || [])) {
      if (!v.archived?.includes(child) && data.leaves[child]?.continuedFrom === row.experimentId)
        result.push({name:child,version:v.version,prior:false});
    }
  }
  return result;
}
