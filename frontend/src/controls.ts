import { controls } from './controlIcons';

export function controlIcon(key: string) {
  const material = document.documentElement.dataset.controls === 'material';
  const [box, sdk, google] = controls[key];
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + (material ? '24 24' : box));
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.control = key;
  for (const path of material ? google : sdk) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', path);
    if (!material) p.setAttribute('fill-rule', 'evenodd');
    svg.append(p);
  }
  return svg;
}

// Keep imports local until the researcher confirms. A cloud file ID is not a local File.
export function chooseFiles(input: HTMLInputElement, accept = input.accept, multiple = false) {
  input.value = '';
  input.accept = accept;
  input.multiple = multiple;
  if (input.showPicker) {
    try { input.showPicker(); return; }
    catch { /* Embedded WebViews may expose but disable showPicker. */ }
  }
  input.click();
}

// Commands use native light dismissal. Arrow navigation must never run a command.
export function showActions(button: HTMLElement, popup: HTMLElement, closed: () => void, point?: {x:number; y:number}) {
  popup.popover = 'auto';
  const removed = new MutationObserver(() => { if (!popup.isConnected) stop.abort(); });
  popup.setAttribute('role', 'menu');
  popup.setAttribute('aria-label', button.getAttribute('aria-label') || button.title);
  button.setAttribute('aria-haspopup', 'menu');
  const items = Array.from(popup.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  for (const item of items) item.setAttribute('role', 'menuitem');
  const dismiss = () => popup.hidePopover();
  const scroll = (e: Event) => { if (!popup.contains(e.target as Node)) dismiss(); };
  const stop = new AbortController();
  const options = { signal: stop.signal };
  removed.observe(document.body, {childList:true, subtree:true});
  stop.signal.addEventListener('abort', () => removed.disconnect(), {once:true});
  window.addEventListener('resize', dismiss, options);
  window.addEventListener('blur', dismiss, options);
  window.addEventListener('scroll', scroll, { ...options, capture: true });
  popup.onbeforetoggle = e => {
    if (e.newState !== 'closed') return;
    stop.abort();
    button.setAttribute('aria-expanded', 'false');
    queueMicrotask(closed);
  };
  popup.onkeydown = e => {
    if (e.key === 'Escape') button.focus({ preventScroll: true });
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = ({ ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: items.length - 1 } as Record<string,number>)[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items[(next + items.length) % items.length].focus();
  };
  popup.showPopover();
  button.setAttribute('aria-expanded', 'true');
  const rect = button.getBoundingClientRect();
  const x = point?.x ?? rect.right - popup.offsetWidth;
  const below = point?.y ?? rect.bottom + 4;
  const above = (point?.y ?? rect.top) - popup.offsetHeight - 4;
  popup.style.left = Math.max(4, Math.min(x, innerWidth - popup.offsetWidth - 4)) + 'px';
  popup.style.top = Math.max(4, below + popup.offsetHeight + 4 > innerHeight ? above : below) + 'px';
  items[0]?.focus({ preventScroll: true });
}

export interface FileOption {
  path: string;
  label: string;
  group?: string;
  disabled?: boolean;
}

// Remote files already have edition-scoped paths. Never present local disk
// paths as possible substitutes for them.
export function fillFiles(select: HTMLSelectElement, title: string, files: FileOption[], selected = '') {
  const groups = new Map<string, HTMLOptGroupElement>();
  const body = document.createDocumentFragment();
  body.append(new Option(files.length ? title : '没有匹配的文件', ''));
  for (const {path, label, group, disabled} of files) {
    let parent: DocumentFragment | HTMLOptGroupElement = body;
    if (group) {
      if (!groups.has(group)) {
        const opt = document.createElement('optgroup');
        opt.label = group;
        groups.set(group, opt);
        body.append(opt);
      }
      parent = groups.get(group)!;
    }
    const option = new Option(label, path);
    option.disabled = !!disabled;
    option.title = path;
    parent.append(option);
  }
  select.replaceChildren(body);
  select.disabled = !files.length;
  select.value = files.some(f => f.path === selected) ? selected : '';
  select.title = select.value || title;
}
