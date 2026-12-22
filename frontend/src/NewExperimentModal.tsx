import { experimentKey } from './experimentIdentity';
import { createSignal, onMount, createMemo } from 'solid-js';
import { AgentFill } from './AgentFill';
import { HostBridge } from './types';
export interface NewExperimentModalProps {
  bridge: HostBridge;
  onClose: () => void;
  onCreated: (experiment: string) => Promise<void>;
}
export function NewExperimentModal({ bridge, onClose, onCreated }: NewExperimentModalProps) {
  const dialogRef = {
    current: null as HTMLDialogElement | null,
  };
  const [experiment, setExperiment] = createSignal('');
  const [group,setGroup] = createSignal('');
  const key = createMemo(() => experimentKey(
    (group() ? group() + '--' : '') + experiment().trim(), bridge.getState().history?.versions));
  const [note, setNote] = createSignal('');
  const [purpose, setPurpose] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  onMount(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  });
  const canSubmit = createMemo(() => !busy() && Boolean(experiment().trim()));
  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit()) return;
    setBusy(true);
    setError('');
    const exp = key();
    try {
      await bridge.createExperimentWithPurpose({
        experiment: exp,
        note: note().trim(),
        purpose: purpose().trim(),
      });
      await onCreated(exp);
      onClose();
    } catch (err: any) {
      setError(err?.message || '创建实验失败。');
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={(el) => {
        dialogRef.current = el;
      }}
      class="chat-dialog km-new-exp-dialog"
      aria-label="新建实验"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit}>
        <h3>新建实验</h3>
        <div class="km-form-stack">
          <div>
            <span>实验名</span>
            <AgentFill
              bridge={bridge}
              field="name"
              extra={() => ({
                note: note(),
                purpose: purpose(),
              })}
            >
              <input
                type="text"
                aria-label="实验名"
                value={experiment()}
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => setExperiment((e.currentTarget as HTMLInputElement).value)}
              />
            </AgentFill>
          </div>
          <div>
            <label>所属实验（可选）<select aria-label="所属实验" value={group()} onChange={e=>setGroup(e.currentTarget.value)}>
              <option value="">独立实验</option>
              {(bridge.getState().experiments || []).map((name:string)=><option value={name}>{name}</option>)}
            </select></label>
            {key()!==experiment().trim() && <p>独立目录与任务标识为 {key()}，可单独对话、运行和裁决。</p>}
          </div>
          <div>
            <span>首个对话注释（可选）</span>
            <AgentFill
              bridge={bridge}
              field="note"
              extra={() => ({
                experiment: experiment(),
                purpose: purpose(),
              })}
            >
              <textarea
                rows={2}
                placeholder="首行为标题，后续行填写说明"
                aria-label="首个对话注释"
                value={note()}
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => setNote(e.currentTarget.value)}
              />
            </AgentFill>
          </div>
          {bridge.getState().id && (
            <details class="km-evo-summary">
              <summary>实验目的（可选）</summary>
              <AgentFill
                bridge={bridge}
                field="purpose"
                extra={() => ({
                  experiment: experiment(),
                  note: note(),
                })}
              >
                <textarea
                  rows={2}
                  aria-label="实验目的"
                  placeholder="输入实验目的"
                  value={purpose()}
                  onInput={(e) => setPurpose(e.currentTarget.value)}
                />
              </AgentFill>
            </details>
          )}
        </div>

        {error() && (
          <p class="km-error-msg" role="alert">
            {error()}
          </p>
        )}

        <div class="row">
          <button type="button" onClick={onClose} disabled={busy()}>
            取消
          </button>
          <button type="submit" class="accent" disabled={!canSubmit()}>
            {note().trim() ? '创建并打开对话' : '仅创建实验'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
