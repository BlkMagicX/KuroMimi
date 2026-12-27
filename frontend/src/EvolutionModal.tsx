import { continuationOptions, continuationPlan, displayExperiment } from './experimentIdentity';
import { readDocument, uploadPublication, type PublicationFile } from './publicationUpload';
import { chooseFiles, controlIcon } from './controls';
import { createMemo, createSignal, onMount, createEffect, on } from 'solid-js';
import { recentFirst } from './treeLayout';
import { AgentFill } from './AgentFill';
import { DocKey, ExploreState, Plan, HostBridge, VERDICT_META, normalizeLeaf } from './types';
export interface EvolutionModalProps {
  bridge: HostBridge;
  data: ExploreState;
  plan?: Plan;
  mode: 'publish' | 'baseline';
  onClose: () => void;
  onSuccess: (newVersion: number) => Promise<void>;
}
interface UploadedFile {
  name: string;
  file?: File;
  text?: string;
}
const DOC_LABELS: Record<DocKey, string> = {
  'mainline.md': '主干',
  'baseline.md': '实验底座',
  'evolution.md': '演进变量',
};
export function EvolutionModal({ bridge, data, mode, plan, onClose, onSuccess }: EvolutionModalProps) {
  const dialogRef = {
    current: null as HTMLDialogElement | null,
  };
  const fileInputRef = {
    current: null as HTMLInputElement | null,
  };
  const head = createMemo(() => data.versions.length);
  const isBackfill = mode === 'baseline';
  const nextVersion = isBackfill ? 1 : head() + 1;
  const slots: DocKey[] = isBackfill ? ['baseline.md'] : ['mainline.md','baseline.md','evolution.md'];
  const requiredSlots: DocKey[] = isBackfill ? ['baseline.md'] : head() === 0 ? ['mainline.md'] : [
    ...(!data.versions[head()-1]?.baseline ? ['baseline.md' as const] : []),
    ...(head() === 1 && !data.versions[0]?.evolution ? ['evolution.md' as const] : []),
  ];
  const sourceVersion = new Map<string, number>();
  for (const v of data.versions) {
    if (v.version >= head()) continue;
    for (const exp of v.experiments) {
      if (!v.archived?.includes(exp)) sourceVersion.set(exp,v.version);
    }
  }
  for (const exp of data.experiments || []) sourceVersion.set(exp,head());
  const validCandidates = [...sourceVersion.keys()].filter(exp =>
    normalizeLeaf(data.leaves?.[exp]).included && Boolean(data.conclusions?.[exp]?.trim()));
  const proposed: Record<string, UploadedFile> = {};
  if (plan) {
    for (const name of slots) {
      const text = plan[name.replace('.md', '') as 'mainline' | 'baseline' | 'evolution'];
      if (text) proposed[name] = { name, text };
    }
  }
  const [basis, setBasis] = createSignal(new Set(validCandidates.filter(e => plan?.basis ? plan.basis.includes(e) : sourceVersion.get(e) === head())));
  const [files, setFiles] = createSignal<Record<string, UploadedFile>>(proposed);

  const candidates = !isBackfill && head() ? data.experiments.filter(name => !data.archived?.includes(name)) : [];
  const [continuing, setContinuing] = createSignal(new Map<string, ReturnType<typeof continuationPlan>>());
  const previousAttachments = isBackfill ? [] : data.versions[head() - 1]?.attachments || [];
  const [inherited, setInherited] = createSignal(new Set(previousAttachments));
  const [uploadTarget, setUploadTarget] = createSignal<string>('');
  const [editingSlot, setEditingSlot] = createSignal<DocKey | null>(null);
  const [previewSlot, setPreviewSlot] = createSignal<DocKey | null>(null);
  const [summary, setSummary] = createSignal(plan?.content || '');
  const material = () => ({
    basis: [...basis()],
    proposed: Object.fromEntries(slots.filter((k) => files()[k]?.text).map((k) => [k, files()[k].text])),
  });
  const [textDraft, setTextDraft] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  onMount(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  });
  const toggleBasis = (exp: string) => {
    const next = new Set(basis());
    if (next.has(exp)) next.delete(exp);
    else next.add(exp);
    setBasis(next);
  };
  const triggerUpload = (slotName = '') => {
    setUploadTarget(slotName);
    const inp = fileInputRef.current;
    if (!inp) return;
    chooseFiles(inp, slotName ? '.md,.markdown,.tex,.txt' : '', !slotName);
  };
  const handleFilesChosen = async (list: FileList | null) => {
    if (!list || !list.length) return;
    setBusy(true);
    setError('');
    try {
      const nextFiles: Record<string, UploadedFile> = Object.assign(Object.create(null), files());

      for (const file of Array.from(list)) {
        const lower = file.name.toLowerCase().replace(/\.(markdown|tex|txt)$/, '.md');
        const isKnownDoc = lower === 'mainline.md' || lower === 'baseline.md' || lower === 'evolution.md';
        if (uploadTarget() && isKnownDoc && lower !== uploadTarget()) {
          throw new Error(`请选择 ${uploadTarget()} 对应的文稿。`);
        }
        const key = uploadTarget() || (isKnownDoc ? lower : file.name);
        if (isKnownDoc && !slots.includes(key as DocKey)) {
          throw new Error(`当前版本不需要 ${key}。`);
        }
        if (slots.includes(key as DocKey)) {
          if (!lower.endsWith('.md')) throw new Error('请使用 Markdown、LaTeX 或纯文本。');
          const text = await readDocument(file);
          if (!text.trim() || text.includes('\0')) {
            throw new Error('文档需要非空的 UTF-8 正文。');
          }
          nextFiles[key] = {
            name: file.name,
            text,
          };

          setEditingSlot(null);
          setPreviewSlot(key as DocKey);
        } else {
          nextFiles[key] = {
            name: file.name,
            file,
          };
        }
      }
      setFiles(nextFiles);

    } catch (err: any) {
      setError(err?.message || '读取文件失败。');
    } finally {
      setBusy(false);
    }
  };
  const prefillFromCurrent = async (slot: DocKey) => {
    if (head() <= 0 || slot === 'evolution.md') return;
    setBusy(true);
    setError('');
    try {
      const b64 = await bridge.readDocBase64(head(), slot);
      const text = bridge.decodeBase64Utf8(b64).replace(/\r\n?/g, '\n');
      setFiles((prev) => ({
        ...prev,
        [slot]: {
          name: `继承自主线 ${head()}`,
          text,
        },
      }));
      setPreviewSlot(null);
      setTextDraft(text);
      setEditingSlot(slot);
    } catch (err: any) {
      setError(err?.message || '无法读取当前版本文档。');
    } finally {
      setBusy(false);
    }
  };
  const applyInlineDraft = (slot: DocKey) => {
    const clean = textDraft().replace(/\r\n?/g, '\n');
    if (!clean.trim() || clean.includes('\0')) {
      setError('文档正文不能为空。');
      return;
    }
    setFiles((prev) => ({
      ...prev,
      [slot]: {
        name: slot,
        text: clean,
      },
    }));
    setEditingSlot(null);
    setPreviewSlot(null);
    setError('');
  };
  const canSubmit = createMemo(
    () => !busy() && !editingSlot() && requiredSlots.every((k) => Boolean(files()[k])),
  );
  const submitEvolution = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit()) return;
    setBusy(true);
    setError('');
    try {
      const hostState = bridge.getState();
      const encodedFiles: Record<string, PublicationFile> = Object.create(null);
      for (const [k, item] of Object.entries(files())) {
        encodedFiles[k] = await uploadPublication(item.file || new Blob([item.text || '']), content => {
          if (bridge.getState() !== hostState) throw Error('工作区已切换。');
          return bridge.call('explore_prepare', { id: hostState.id, action: 'upload', content });
        });
      }
      if (bridge.getState() !== hostState) throw Error('工作区已切换。');
      const payload: Record<string, any> = {
        revision: data.revision,
        accessRevision: data.accessRevision || '',
        scope: [data.experiments, data.archived],
        version: nextVersion,
        files: encodedFiles,
      };
      if (!isBackfill) {
        payload.basis = [...basis()];
        if (continuing().size) payload.continuations = [...continuing().values()];
        payload.inheritAttachments = previousAttachments.filter(name => inherited().has(name));
        if (summary().trim()) payload.summary = summary().trim();
      }
      const receipt = await bridge.call('explore_prepare', {
        id: hostState.id,
        action: mode,
        content: JSON.stringify(payload),
      });
      const confirmTitle = isBackfill ? '补齐实验底座？' : `确认发布主线 ${nextVersion}？`;
      const confirmDetail = isBackfill
        ? '补齐后当前版本仍可修改。'
        : head() > 0
          ? `主线 ${head()} 及其实验将冻结为只读历史，此操作不可撤销。`
          : '现有实验将归入主线 1。';
      const attachmentNotes = !isBackfill && (previousAttachments.length || attachments().length)
        ? '继承 ' + inherited().size + ' 份附件，新增 ' + attachments().length + ' 份。' : '';
      const carryNotes = continuing().size ? '延续实验 ' + [...continuing().values()].map(p => p.label + (p.models ? '（含模型）' : '') + (p.outputs ? '（含输出）' : '')).join('、') + '。' : '';
      const decisions = slots.map(k => DOC_LABELS[k] + (files()[k] ? "（提交）" : head() ? "（沿用）" : "（未提供）")).join("、");
      if (!(await bridge.ask(confirmTitle, decisions + "。" + attachmentNotes + carryNotes + confirmDetail))) {
        await bridge.call('explore_prepare', {id:hostState.id,action:'cancel',content:receipt.ticket}).catch(() => {});
        setBusy(false);
        return;
      }
      await bridge.call('explore_confirm', {
        id: hostState.id,
        ...receipt,
      });
      if (!isBackfill && !summary().trim()) {
        void bridge
          .call('explore_summarize', {
            id: hostState.id,
            version: String(nextVersion),
          })
          .then(() => (globalThis as any).__kuromimiRefreshWorkbench?.())
          .catch(() => {});
      }
      await onSuccess(nextVersion);
      onClose();
    } catch (err: any) {
      setError(err?.message || '提交失败。');
      setBusy(false);
    }
  };
  const attachments = createMemo(() => Object.keys(files()).filter((k) => !slots.includes(k as DocKey)));
  const basisList = recentFirst(data, validCandidates);
  const previewRef = {
    current: null as HTMLElement | null,
  };
  const shown = createMemo(() =>
    previewSlot() && editingSlot() !== previewSlot() ? files()[previewSlot()!]?.text : '',
  );
  createEffect(
    on([() => previewSlot(), () => shown(), () => bridge], () => {
      if (previewRef.current && previewSlot() && shown())
        void bridge.renderDraft(previewRef.current, previewSlot()!, shown()!);
    }),
  );
  return (
    <dialog
      ref={(el) => {
        dialogRef.current = el;
      }}
      class="km-evo-dialog"
      aria-label={isBackfill ? '补齐实验底座' : `发布主线 ${nextVersion}`}
      onClose={onClose}
    >
      <form onSubmit={submitEvolution} class="km-evo-form">
        <header class="km-evo-header">
          <h3>{isBackfill ? '补齐实验底座' : `发布主线 ${nextVersion}`}</h3>
          <button type="button" class="km-evo-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <input
          ref={(el) => {
            fileInputRef.current = el;
          }}
          type="file"
          hidden
          onChange={(e) => handleFilesChosen((e.currentTarget as HTMLInputElement).files)}
        />

        {!isBackfill && head() > 0 && (
          <details class="km-evo-summary">
            <summary>演进摘要{summary().trim() ? ' · 已填写' : ''}</summary>
            <AgentFill bridge={bridge} field="summary" version={head()} extra={material}>
              <textarea
                rows={2}

                value={summary()}
                placeholder="留空则在发布后自动生成"
                onInput={(e) => setSummary(e.currentTarget.value)}
              />
            </AgentFill>
          </details>
        )}
        {!isBackfill && head() > 0 && validCandidates.length > 0 && (
          <section class={`km-evo-basis ${basisList.length === 0 ? 'is-collapsed' : ''}`}>
            <div class="km-evo-basis-bar">
              <div class="km-evo-basis-title">
                <span>演进依据</span>
                {basis().size > 0 && <small class="km-count-pill">已选 {basis().size}</small>}
              </div>
            </div>
            {basisList.length > 0 && (
              <div class="km-basis-grid">
                {basisList.map((exp) => {
                  const meta = normalizeLeaf(data.leaves?.[exp]);
                  const vm = VERDICT_META[meta.verdict];
                  const checked = basis().has(exp);
                  const conc = (data.conclusions?.[exp] || meta.hypothesis || '').trim();
                  return (
                    <label class={`km-basis-item verdict-${meta.verdict} ${checked ? 'is-checked' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleBasis(exp)} />
                      <span class={`km-verdict-tag verdict-${meta.verdict}`}>{vm.short}</span>
                      <div class="km-basis-text">
                        <strong>主线 {sourceVersion.get(exp)} · {exp}</strong>
                        {conc && <small>{conc.slice(0, 68)}</small>}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section class="km-evo-doc-group">
          {slots.map((slot) => {
            const item = files()[slot];
            const isReq = requiredSlots.includes(slot);

            const isEditing = editingSlot() === slot;
            const isPreviewing = !isEditing && previewSlot() === slot && Boolean(item?.text);
            return (
              <div class={`km-doc-slot ${item ? 'has-file' : ''}`}>
                <div class="km-doc-slot-bar">
                  <div class="km-doc-slot-name">
                    <span class={`km-slot-dot ${item ? 'is-done' : ''}`} />
                    <strong>{DOC_LABELS[slot]}</strong>
                    {!item && <span class="km-req-tag">{isReq ? '必填' : head() > 0 ? '沿用上版' : '可选'}</span>}
                  </div>

                  <div class="km-slot-controls">
                    <button type="button" class="km-btn-subtle" onClick={() => triggerUpload(slot)}>
                      {controlIcon('upload')} 导入文档
                    </button>
                    <button
                      type="button"
                      class="km-btn-subtle"
                      onClick={() => {
                        if (isEditing) {
                          setEditingSlot(null);
                        } else {
                          setPreviewSlot(null);
                          setTextDraft(item?.text || '');
                          setEditingSlot(slot);
                        }
                      }}
                    >
                      {item ? '编辑' : '撰写'}
                    </button>
                    {head() > 0 && slot !== 'evolution.md' && !item && (
                      <button type="button" class="km-btn-subtle" onClick={() => prefillFromCurrent(slot)}>
                        继承主线 {head()}
                      </button>
                    )}
                    {item?.text && !isEditing && (
                      <button
                        type="button"
                        class="km-btn-subtle"
                        onClick={() => setPreviewSlot(isPreviewing ? null : slot)}
                      >
                        {isPreviewing ? '收起' : '预览'}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div class="km-doc-slot-editor">
                    <AgentFill bridge={bridge} field={slot} version={head()} extra={material}>
                      <textarea
                        rows={8}
                        value={textDraft()}
                        spellcheck={false}
                        placeholder={`输入${DOC_LABELS[slot]}内容…`}
                        onInput={(e) => setTextDraft((e.currentTarget as HTMLTextAreaElement).value)}
                      />
                    </AgentFill>
                    <div class="km-editor-actions">
                      <button type="button" onClick={() => setEditingSlot(null)}>
                        取消
                      </button>
                      <button type="button" class="accent" onClick={() => applyInlineDraft(slot)}>
                        保存草稿
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>

        {previousAttachments.length > 0 && (
          <section>
            <strong>继承上一版附件</strong>
            <div class="km-chip-list">
              {previousAttachments.map(name => (
                <label class="km-evidence-chip">
                  <input type="checkbox" checked={inherited().has(name)} disabled={busy()}
                    onChange={e => {
                      const next = new Set(inherited());
                      if (e.currentTarget.checked) next.add(name);
                      else next.delete(name);
                      setInherited(next);
                    }} />
                  <span>{name}</span>
                </label>
              ))}
            </div>
          </section>
        )}
        {attachments().length > 0 && (
          <div class="km-chip-list">
            {attachments().map((att) => (
              <span class="km-evidence-chip">
                <span>{att}</span>
                <button
                  type="button"
                  class="km-chip-remove"
                  aria-label={`移除 ${att}`}
                  onClick={() => {
                    const next = {
                      ...files(),
                    };
                    delete next[att];
                    setFiles(next);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {candidates.length > 0 && <section>
          <strong>延续实验（可选）</strong>
          <div class="km-chip-list">
            {candidates.map(name => <label class="km-evidence-chip">
              <input type="checkbox" disabled={busy()} checked={continuing().has(name)}
                onChange={e => {
                  const next=new Map(continuing());
                  if (e.currentTarget.checked) next.set(name,continuationPlan(data,name,head(),true));
                  else next.delete(name);
                  setContinuing(next);
                }} />
              <span>{displayExperiment(data,name,head())}</span>
            </label>)}
          </div>
          {[...continuing().values()].map(plan => <details>
            <summary>{plan.label} · 延续范围</summary>
            <div class="km-chip-list">
              {continuationOptions.map(([key,label]) => <label class="km-evidence-chip">
                <input type="checkbox" checked={plan[key]} disabled={busy()} onChange={e => {
                  plan[key]=e.currentTarget.checked;
                }} />{label}
              </label>)}
            </div>
            <small>不复制 raw。历史消息仅在新建对话时按选择引用。</small>
          </details>)}
        </section>}

        {error() && (
          <p class="km-error-msg" role="alert">
            {error()}
          </p>
        )}

        <footer class="km-evo-footer">
          {!isBackfill && (
            <button type="button" class="km-btn-subtle" onClick={() => triggerUpload('')}>
              {controlIcon('attach')} 添加更多附件
            </button>
          )}
          <div class="km-evo-submit-group">
            <button type="button" onClick={onClose} disabled={busy()}>
              取消
            </button>
            <button type="submit" class="accent" disabled={!canSubmit()}>
              {isBackfill ? '确认补齐' : '确认演进'}
            </button>
          </div>
        </footer>
      </form>
      {shown() && (
        <aside
          class="draft-reader"
          ref={(el) => {
            previewRef.current = el;
          }}
        />
      )}
    </dialog>
  );
}
