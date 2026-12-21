import { createContext, createMemo, createSignal, useContext } from 'solid-js';
import type { ChatItem } from './types';

interface SavedFocus {
  focused: boolean;
  dialog: { id: string; agent?: string } | null;
  expanded: string[];
  pose: { x: number; y: number; zoom: number };
}
export function createFocus(chats: () => ChatItem[], saved: SavedFocus | undefined, active: boolean) {
  const [focused, focus] = createSignal<boolean>(saved?.focused ?? active);
  const [dialog, change] = createSignal<{ id: string; agent?: string } | null>(saved?.dialog ?? null);
  const [preview, show] = createSignal<{ name: string; path: string }>();
  const [expanded, expand] = createSignal(new Set<string>(saved?.expanded ?? []));
  const refs = createMemo(() => {
    const d = dialog();
    if (!d) return;
    const agents = chats().find((c) => c.binding === d.id)?.agents ?? {};
    const entries = d.agent
      ? (agents[d.agent]?.latest ?? [])
      : Object.values(agents).flatMap((a) => a.current);
    const result = new Map<string, string>();
    for (const ref of entries) {
      if (!result.has(ref.source) || ref.kind === 'manual') result.set(ref.source, ref.kind);
    }
    return result;
  });
  function select(id: string, agent?: string) {
    focus(true);
    change((old) => (old?.id === id && old.agent === agent ? null : { id, agent }));
  }
  function toggle(name: string) {
    expand((old) => {
      const next = new Set(old);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }
  function reset(active = false) {
    focus(active);
    change(null);
    show(undefined);
  }
  return {
    focused,
    dialog,
    select,
    refs,
    expanded,
    toggle,
    preview,
    show,
    reset,
    pose: saved?.pose ?? { x: 0, y: 0, zoom: 1 },
    save: () => ({ focused: focused(), dialog: dialog(), expanded: [...expanded()] }),
  };
}
export const Focus = createContext<ReturnType<typeof createFocus>>();
export const useFocus = () => useContext(Focus)!;
