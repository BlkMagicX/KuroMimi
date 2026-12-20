import { AgentFill } from './AgentFill';
import { useEffect, useRef, useState } from 'preact/hooks';
import { HostBridge } from './types';

export interface NewExperimentModalProps {
  bridge: HostBridge;
  onClose: () => void;
  onCreated: (experiment: string) => Promise<void>;
}

export function NewExperimentModal({
  bridge,
  onClose,
  onCreated,
}: NewExperimentModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [experiment, setExperiment] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);

  const canSubmit = !busy && Boolean(experiment.trim()) && Boolean(note.trim());

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    const exp = experiment.trim();
    try {
      await bridge.createExperimentWithHypothesis({
        experiment: exp,
        note: note.trim(),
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
      ref={dialogRef}
      className="chat-dialog km-new-exp-dialog"
      aria-label="新建实验"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit}>
        <h3>新建实验</h3>
        <div className="km-form-stack">
          <div>
            <span>实验名</span>
            <AgentFill bridge={bridge} field="name" extra={()=>({note})}>
              <input
                type="text"
                aria-label="实验名" maxLength={80}
                value={experiment}
                autoComplete="off"
                spellcheck={false}
                onInput={(e) => setExperiment((e.currentTarget as HTMLInputElement).value)}
              />
            </AgentFill>
          </div>
          <div>
            <span>首个对话注释</span>
            <AgentFill bridge={bridge} field="note" extra={()=>({experiment})}>
              <input
                type="text"
                aria-label="首个对话注释" maxLength={80}
                value={note}
                autoComplete="off"
                spellcheck={false}
                onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)}
              />
            </AgentFill>
          </div>
        </div>

        {error && (
          <p className="km-error-msg" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="accent" disabled={!canSubmit}>
            创建并打开对话
          </button>
        </div>
      </form>
    </dialog>
  );
}
