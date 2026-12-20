import { recentFirst } from './treeLayout';
import { AgentFill } from './AgentFill';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  DocKey,
  ExploreState,
  HostBridge,
  VERDICT_META,
  normalizeLeaf,
} from './types';

export interface EvolutionModalProps {
  bridge: HostBridge;
  data: ExploreState;
  mode: 'publish' | 'baseline';
  onClose: () => void;
  onSuccess: (newVersion: number) => Promise<void>;
}

interface UploadedFile {
  name: string;
  base64: string;
  text?: string;
}

const DOC_LABELS: Record<DocKey, string> = {
  'mainline.md': '主干',
  'baseline.md': '实验底座',
  'evolution.md': '演进变量',
};

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('文件读取失败。'));
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.readAsDataURL(file);
  });
}

export function EvolutionModal({
  bridge,
  data,
  mode,
  onClose,
  onSuccess,
}: EvolutionModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const head = data.versions.length;
  const isBackfill = mode === 'baseline';
  const nextVersion = isBackfill ? 1 : head + 1;

  const slots: DocKey[] = isBackfill
    ? ['baseline.md']
    : head === 0
    ? ['mainline.md', 'baseline.md']
    : ['mainline.md', 'baseline.md', 'evolution.md'];
  const requiredSlots: DocKey[] = isBackfill
    ? ['baseline.md']
    : head === 0
    ? ['mainline.md']
    : ['mainline.md', 'baseline.md', 'evolution.md'];

  const validCandidates = (data.experiments || []).filter((exp) => {
    const vd = normalizeLeaf(data.leaves?.[exp]).verdict;
    return VERDICT_META[vd].valid && Boolean(data.conclusions?.[exp]?.trim());
  });
  const [basis, setBasis] = useState<Set<string>>(() => new Set(validCandidates));
  const [files, setFiles] = useState<Record<string, UploadedFile>>({});
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());
  const [uploadTarget, setUploadTarget] = useState<string>('');
  const [editingSlot, setEditingSlot] = useState<DocKey | null>(null);
  const [previewSlot, setPreviewSlot] = useState<DocKey | null>(null);
  const [summary, setSummary] = useState('');
  const material = () => ({ basis:[...basis], proposed: Object.fromEntries(slots.filter(k=>files[k]?.text).map(k=>[k,files[k].text])) });
  const [textDraft, setTextDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);

  const toggleBasis = (exp: string) => {
    const next = new Set(basis);
    if (next.has(exp)) next.delete(exp);
    else next.add(exp);
    setBasis(next);
  };

  const triggerUpload = (slotName = '') => {
    setUploadTarget(slotName);
    const inp = fileInputRef.current;
    if (!inp) return;
    inp.value = '';
    inp.multiple = !slotName;
    inp.accept = slotName ? '.md' : '';
    inp.click();
  };

  const handleFilesChosen = async (list: FileList | null) => {
    if (!list || !list.length) return;
    setBusy(true);
    setError('');
    try {
      const nextFiles = { ...files };
      const nextRev = new Set(reviewed);
      for (const file of Array.from(list)) {
        if (file.size > 24 * 1024 * 1024) throw new Error('单个文件不能超过 24 MiB。');
        const lower = file.name.toLowerCase();
        const isKnownDoc =
          lower === 'mainline.md' || lower === 'baseline.md' || lower === 'evolution.md';
        if (uploadTarget && isKnownDoc && lower !== uploadTarget) {
          throw new Error(`请选择 ${uploadTarget} 对应的 Markdown 文件。`);
        }
        const key = uploadTarget || (isKnownDoc ? lower : file.name);
        if (isKnownDoc && !slots.includes(key as DocKey)) {
          throw new Error(`当前版本不需要 ${key}。`);
        }
        const b64 = await fileToBase64(file);
        if (slots.includes(key as DocKey)) {
          if (!lower.endsWith('.md')) throw new Error('请使用 .md 格式。');
          const text = bridge.decodeBase64Utf8(b64).replace(/\r\n?/g, '\n');
          if (!text.trim() || text.includes('\0')) {
            throw new Error('文档需要非空的 UTF-8 正文。');
          }
          nextFiles[key] = { name: file.name, base64: toBase64Utf8(text), text };
          nextRev.delete(key);
          setEditingSlot(null);
          setPreviewSlot(key as DocKey);
        } else {
          nextFiles[key] = { name: file.name, base64: b64 };
        }
      }
      setFiles(nextFiles);
      setReviewed(nextRev);
    } catch (err: any) {
      setError(err?.message || '读取文件失败。');
    } finally {
      setBusy(false);
    }
  };

  const prefillFromCurrent = async (slot: DocKey) => {
    if (head <= 0 || slot === 'evolution.md') return;
    setBusy(true);
    setError('');
    try {
      const b64 = await bridge.readDocBase64(head, slot);
      const text = bridge.decodeBase64Utf8(b64).replace(/\r\n?/g, '\n');
      setFiles((prev) => ({
        ...prev,
        [slot]: { name: `继承自主线 ${head}`, base64: toBase64Utf8(text), text },
      }));
      setReviewed((prev) => {
        const n = new Set(prev);
        n.delete(slot);
        return n;
      });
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
    const clean = textDraft.replace(/\r\n?/g, '\n');
    if (!clean.trim() || clean.includes('\0')) {
      setError('文档正文不能为空。');
      return;
    }
    setFiles((prev) => ({
      ...prev,
      [slot]: { name: slot, base64: toBase64Utf8(clean), text: clean },
    }));
    setReviewed((prev) => {
      const n = new Set(prev);
      n.add(slot);
      return n;
    });
    setEditingSlot(null);
    setPreviewSlot(null);
    setError('');
  };

  const canSubmit =
    !busy &&
    !editingSlot &&
    requiredSlots.every((k) => Boolean(files[k]) && reviewed.has(k));

  const submitEvolution = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const hostState = bridge.getState();
      const encodedFiles: Record<string, string> = {};
      for (const [k, item] of Object.entries(files)) {
        encodedFiles[k] = item.base64;
      }
      const payload: Record<string, any> = {
        revision: data.revision,
        accessRevision: data.accessRevision || '',
        scope: [data.experiments, data.archived],
        version: nextVersion,
        files: encodedFiles,
      };
      if (!isBackfill) {
        payload.basis = [...basis];
        if (summary.trim()) payload.summary=summary.trim();
      }
      const receipt = await bridge.call('explore_prepare', {
        id: hostState.id,
        action: mode,
        content: JSON.stringify(payload),
      });
      const confirmTitle = isBackfill ? '补齐实验底座？' : `确认发布主线 ${nextVersion}？`;
      const confirmDetail = isBackfill
        ? '补齐后当前版本仍可修改。'
        : head > 0
        ? `主线 ${head} 及其实验将冻结为只读历史，此操作不可撤销。`
        : '现有实验将归入主线 1。';
      if (!(await bridge.ask(confirmTitle, confirmDetail))) {
        setBusy(false);
        return;
      }
      await bridge.call('explore_confirm', { id: hostState.id, ...receipt });
      if (!isBackfill && !summary.trim()) {
        void bridge.call('explore_summarize',{id:hostState.id, version:String(nextVersion)})
          .then(()=> (globalThis as any).__kuromimiRefreshWorkbench?.()).catch(()=>{});
      }
      await onSuccess(nextVersion);
      onClose();
    } catch (err: any) {
      setError(err?.message || '提交失败。');
      setBusy(false);
    }
  };

  const attachments = Object.keys(files).filter((k) => !slots.includes(k as DocKey));
  const basisList = recentFirst(data,validCandidates);
  const previewRef=useRef<HTMLElement>(null);
  const shown=previewSlot && editingSlot!==previewSlot ? files[previewSlot]?.text : '';
  useEffect(()=>{
    if(previewRef.current && previewSlot && shown)void bridge.renderDraft(previewRef.current,previewSlot,shown);
  },[previewSlot,shown,bridge]);

  return (
    <dialog
      ref={dialogRef}
      className="km-evo-dialog"
      aria-label={isBackfill ? '补齐实验底座' : `发布主线 ${nextVersion}`}
      onClose={onClose}
    >
      <form onSubmit={submitEvolution} className="km-evo-form">
        <header className="km-evo-header">
          <h3>{isBackfill ? '补齐实验底座' : `发布主线 ${nextVersion}`}</h3>
          <button
            type="button"
            className="km-evo-close"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </header>

        <input
          ref={fileInputRef}
          type="file"
          hidden
          onChange={(e) => handleFilesChosen((e.currentTarget as HTMLInputElement).files)}
        />

        {!isBackfill && head>0 && <details className="km-evo-summary">
          <summary>演进摘要{summary.trim() ? ' · 已填写' : ''}</summary>
          <AgentFill bridge={bridge} field="summary" version={head} extra={material}>
            <textarea rows={2} maxLength={400} value={summary} placeholder="留空则在发布后自动生成"
              onInput={e=>setSummary(e.currentTarget.value)}/>
          </AgentFill>
        </details>}
        {!isBackfill && head > 0 && validCandidates.length > 0 && (
          <section className={`km-evo-basis ${basisList.length === 0 ? 'is-collapsed' : ''}`}>
            <div className="km-evo-basis-bar">
              <div className="km-evo-basis-title">
                <span>演进实验依据</span>
                {basis.size > 0 && <small className="km-count-pill">已选 {basis.size}</small>}
              </div>
            </div>
            {basisList.length > 0 && (
              <div className="km-basis-grid">
                {basisList.map((exp) => {
                  const meta = normalizeLeaf(data.leaves?.[exp]);
                  const vm = VERDICT_META[meta.verdict];
                  const checked = basis.has(exp);
                  const conc = (data.conclusions?.[exp] || meta.hypothesis || '').trim();
                  return (
                    <label
                      key={exp}
                      className={`km-basis-item verdict-${meta.verdict} ${
                        checked ? 'is-checked' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBasis(exp)}
                      />
                      <span className={`km-verdict-tag verdict-${meta.verdict}`}>
                        {vm.short}
                      </span>
                      <div className="km-basis-text">
                        <strong>{exp}</strong>
                        {conc && <small>{conc.slice(0, 68)}</small>}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section className="km-evo-doc-group">
          {slots.map((slot) => {
            const item = files[slot];
            const isReq = requiredSlots.includes(slot);
            const isRev = reviewed.has(slot);
            const isEditing = editingSlot === slot;
            const isPreviewing = !isEditing && previewSlot === slot && Boolean(item?.text);

            return (
              <div
                key={slot}
                className={`km-doc-slot ${isRev ? 'is-reviewed' : item ? 'has-file' : ''}`}
              >
                <div className="km-doc-slot-bar">
                  <div className="km-doc-slot-name">
                    <span
                      className={`km-slot-dot ${
                        isRev ? 'is-done' : item ? 'is-pending' : ''
                      }`}
                    />
                    <strong>{DOC_LABELS[slot]}</strong>
                    {!item && (
                      <span className="km-req-tag">{isReq ? '必填' : '可选'}</span>
                    )}
                  </div>

                  <div className="km-slot-controls">
                    <button
                      type="button"
                      className="km-btn-subtle"
                      onClick={() => triggerUpload(slot)}
                    >
                      导入 .md
                    </button>
                    <button
                      type="button"
                      className="km-btn-subtle"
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
                    {head > 0 && slot !== 'evolution.md' && !item && (
                      <button
                        type="button"
                        className="km-btn-subtle"
                        onClick={() => prefillFromCurrent(slot)}
                      >
                        继承主线 {head}
                      </button>
                    )}
                    {item?.text && !isEditing && (
                      <button
                        type="button"
                        className="km-btn-subtle"
                        onClick={() => setPreviewSlot(isPreviewing ? null : slot)}
                      >
                        {isPreviewing ? '收起' : '预览'}
                      </button>
                    )}
                    {item && isReq && (
                      <button
                        type="button"
                        className={`km-review-pill ${isRev ? 'is-done' : ''}`}
                        onClick={() => {
                          const next = new Set(reviewed);
                          if (isRev) next.delete(slot);
                          else next.add(slot);
                          setReviewed(next);
                        }}
                      >
                        {isRev ? '已核对' : '请核对'}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="km-doc-slot-editor">
                    <AgentFill bridge={bridge} field={slot} version={head} extra={material} key={slot}>
                      <textarea
                        rows={8}
                        value={textDraft}
                        spellcheck={false}
                        placeholder={`输入${DOC_LABELS[slot]}内容…`}
                        onInput={(e) => setTextDraft((e.currentTarget as HTMLTextAreaElement).value)}
                      />
                    </AgentFill>
                    <div className="km-editor-actions">
                      <button type="button" onClick={() => setEditingSlot(null)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="accent"
                        onClick={() => applyInlineDraft(slot)}
                      >
                        核对并保存
                      </button>
                    </div>
                  </div>
                )}

              </div>
            );
          })}
        </section>

        {attachments.length > 0 && (
          <div className="km-chip-list">
            {attachments.map((att) => (
              <span key={att} className="km-evidence-chip">
                <span>{att}</span>
                <button
                  type="button"
                  className="km-chip-remove"
                  aria-label={`移除 ${att}`}
                  onClick={() => {
                    const next = { ...files };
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

        {error && (
          <p className="km-error-msg" role="alert">
            {error}
          </p>
        )}

        <footer className="km-evo-footer">
          {!isBackfill && (
            <button type="button" className="km-btn-subtle" onClick={() => triggerUpload('')}>
              添加更多附件
            </button>
          )}
          <div className="km-evo-submit-group">
            <button type="button" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="accent" disabled={!canSubmit}>
              {isBackfill ? '确认补齐' : '确认演进'}
            </button>
          </div>
        </footer>
      </form>
      {shown && <aside className="draft-reader" ref={previewRef} />}
    </dialog>
  );
}
