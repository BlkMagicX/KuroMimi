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
  const [note, setNote] = createSignal('');
  const [purpose, setPurpose] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  onMount(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  });
  const canSubmit = createMemo(() => !busy() && Boolean(experiment().trim()) && Boolean(note().trim()));
  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit()) return;
    setBusy(true);
    setError('');
    const exp = experiment().trim();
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
                maxLength={80}
                value={experiment()}
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => setExperiment((e.currentTarget as HTMLInputElement).value)}
              />
            </AgentFill>
          </div>
          <div>
            <span>首个对话注释</span>
            <AgentFill
              bridge={bridge}
              field="note"
              extra={() => ({
                experiment: experiment(),
                purpose: purpose(),
              })}
            >
              <input
                type="text"
                aria-label="首个对话注释"
                maxLength={80}
                value={note()}
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)}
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
                  maxLength={500}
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
            创建并打开对话
          </button>
        </div>
      </form>
    </dialog>
  );
}
