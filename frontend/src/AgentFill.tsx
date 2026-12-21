import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import type { HostBridge } from './types';
interface Props {
  bridge: HostBridge;
  field: string;
  experiment?: string;
  version?: number;
  extra?: () => Record<string, unknown>;
  children?: JSX.Element;
  control?: HTMLInputElement | HTMLTextAreaElement;
}

// The same inline control serves the workbench and the native panel forms.
export function AgentFill({ bridge, field, experiment, version, extra, children, control }: Props) {
  const root = {
    current: null as HTMLDivElement | null,
  };
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [instruction, setInstruction] = createSignal('');
  const state = bridge.getState();
  const enabled = state.id && !state.shared;
  const target = () =>
    control || root.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea,input');
  const generate = async () => {
    const input = target();
    if (!input || busy() || input.disabled || input.readOnly) return;
    const value = input.value;
    const current = root.current;
    const edition = String(
      version ?? state.history?.versions?.length ?? state.versions?.length ?? state.mainlineVersion ?? 0,
    );
    const material = extra?.() || {};
    const context = JSON.stringify(material);
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const images =
        field === 'conclusion' && experiment ? await bridge.evidencePages(experiment, edition) : undefined;
      if (state !== bridge.getState() || !input.isConnected) return;
      const response = await bridge.call('explore_fill', {
        ...(images
          ? {
              images,
            }
          : {}),
        id: state.id,
        path: field,
        version: edition,
        ...(experiment
          ? {
              experiment,
            }
          : {}),
        content: JSON.stringify({
          value,
          instruction: instruction(),
          ...material,
        }),
      });
      if (!current?.isConnected || !input.isConnected || state !== bridge.getState() || input !== target())
        return;
      if (
        value !== input.value ||
        input.readOnly ||
        input.disabled ||
        context !== JSON.stringify(extra?.() || {})
      ) {
        setError('内容已变化，保留了你的修改。');
        return;
      }
      input.value = response.content;
      input.dispatchEvent(
        new Event('input', {
          bubbles: true,
        }),
      );
      setOpen(false);
      setInstruction('');
      setNotice(response.notice || '');
      input.focus({
        preventScroll: true,
      });
    } catch (err: any) {
      setError(err.message || '生成失败，请重试。');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      ref={(el) => {
        root.current = el;
      }}
      class={enabled && !control ? 'km-assisted' : ''}
    >
      {children}
      {enabled && (
        <>
          <button
            type="button"
            class="km-write"
            aria-label="Agent 填写"
            title="Agent 填写"
            aria-expanded={open()}
            aria-busy={busy()}
            disabled={busy()}
            onClick={(e) => {
              e.preventDefault();
              setOpen(!open());
              setError('');
            }}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M8 3 Q8.7 10 15 11 Q8.7 11.8 8 18 Q7.3 11.8 1 11 Q7.3 10 8 3Z M15 1v6 M12 4h6" />
            </svg>
          </button>
          {open() && (
            <div class="km-write-row">
              <input
                autofocus
                placeholder="补充要求（可选）"
                aria-label="给 Agent 的要求"
                maxLength={1200}
                value={instruction()}
                disabled={busy()}
                onInput={(e) => setInstruction(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.isComposing) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void generate();
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                  }
                }}
              />
              <button type="button" disabled={busy()} onClick={generate}>
                填写
              </button>
            </div>
          )}
          {notice() && <small role="status">{notice()}</small>}
          {error() && (
            <small role="alert" class="km-error-msg">
              {error()}
            </small>
          )}
        </>
      )}
    </div>
  );
}
export function assistInput(input: HTMLInputElement | HTMLTextAreaElement, props: Props) {
  const wrapper = document.createElement('div');
  wrapper.className = 'km-assisted';
  input.replaceWith(wrapper);
  const mount = document.createElement('div');
  wrapper.append(input, mount);
  render(() => <AgentFill {...props} control={input} />, mount);
}
