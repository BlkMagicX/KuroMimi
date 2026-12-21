import { createRenderEffect, createRoot, createSignal } from 'solid-js';

type Tab = 'Explore' | 'Sync' | 'Monitor' | 'Settings';
type Scope = { workspace?: string; id?: string; sync?: { supported?: boolean } };

// Keep mounted tabs in the host DOM. Their input state, preview buffers,
// scroll positions and viewport transforms belong to the selected workspace.
export function navigation(body: HTMLElement, divider: HTMLElement) {
  return createRoot((dispose) => {
    const tabs = new Map<Tab, HTMLElement>();
    const buttons = document.querySelectorAll<HTMLButtonElement>('nav [data-page]');
    const main = body.closest('main')!;
    const [current, setCurrent] = createSignal<{ tab: Tab; scope: Scope }>();
    createRenderEffect(() => {
      const active = current();
      if (!active) return;
      const { tab, scope } = active;
      main.classList.toggle('exploring', tab === 'Explore' && !!scope.workspace);
      main.classList.toggle('monitoring', tab === 'Monitor' && !!scope.id);
      body.classList.toggle('syncing', tab === 'Sync' && !!scope.id && !!scope.sync?.supported);
      for (const button of buttons) {
        const selected = button.dataset.page === tab;
        if (button.getAttribute('aria-pressed') === String(selected)) continue;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
    });
    return {
      dispose,
      has: (tab: Tab) => tabs.has(tab),
      reset(content: HTMLElement) {
        for (const pane of tabs.values()) if (pane !== content) pane.remove();
        tabs.clear();
        setCurrent(undefined);
      },
      open(tab: Tab, scope: Scope, content: HTMLElement) {
        const cached = tabs.get(tab);
        if (cached !== content && tabs.size) {
          content.hidden = true;
          content.removeAttribute('id');
          content = cached || document.createElement('section');
          if (!cached) body.insertBefore(content, divider);
          content.id = 'content';
          content.hidden = false;
        }
        tabs.set(tab, content);
        if (current()?.tab !== tab || current()?.scope !== scope) setCurrent({ tab, scope });
        return content;
      },
    };
  });
}
