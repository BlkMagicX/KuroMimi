import { agy, call, info, node, openHostFile, state } from './panel';
import { renderContent, toolButton, type PreviewData, type RenderTarget } from './render';

// An acknowledged open belongs to the host. Never start a second byte reader on success.
let fileMethodMissing = false;
const opening = new WeakMap<object, Map<string, Promise<boolean>>>();
export const canOpenNative = () => agy ? AgyHost.nativeFiles : !fileMethodMissing;
export function nativeFirst(scope, current: () => boolean): Promise<boolean> {
  if (!canOpenNative() || !current()) return Promise.resolve(false);
  const workspace = state;
  if (!opening.has(workspace)) opening.set(workspace, new Map());
  const requests = opening.get(workspace);
  const key = JSON.stringify(scope);
  const pending = requests.get(key);
  if (pending) return pending;
  const task = (async () => {
    try {
      let request = scope;
      if (!scope.listing && scope.path.startsWith('outputs/')) {
        const path = scope.path.slice(8);
        const experiment = path.split('/')[0];
        const version = Number(scope.version);
        const listing = await call('published_files', {id:scope.id, experiment,
          ...(version && version < workspace.versions?.length ? {version:String(version)} : {})});
        if (!current() || state !== workspace || !listing.files.some(f => f.path === path)) return false;
        request = {id:scope.id, listing:listing.listing, experiment, path};
      }
      const file = await call('native_preview', request);
      if (state !== workspace || !current()) return false;
      return await openHostFile(file);
    } catch (error) {
      if (error.code === -32601 && !agy) fileMethodMissing = true;
      if (error.message?.includes('文件列表已过期')) throw error;
      if (state === workspace && current() && error.message?.includes('超时'))
        info('宿主尚未确认打开，已切回面板预览。');
      return false;
    } finally {
      requests.delete(key);
    }
  })();
  requests.set(key, task);
  return task;
}

export function nativeButton(scope, current: () => boolean) {
  const open = toolButton('在宿主中打开', 'external', async () => {
    if (open.disabled) return;
    open.disabled = true;
    try {
      if (!(await nativeFirst(scope, current)) && current()) info('宿主未能打开文件，仍可在此预览。', true);
    } catch (error) {
      if (current()) info(error.message, true);
    } finally {
      open.disabled = false;
    }
  });
  return open;
}

// A view owns its DOM and rendering jobs. Only the source bytes are shared.
const detached = new Set<() => void>();
export function closeDetached() {
  for (const close of [...detached]) close();
}
window.addEventListener('pagehide', closeDetached);

export function barOf(...items: Node[]) {
  const bar = node('div', null, 'reader-bar');
  bar.append(...items);
  return bar;
}

export async function renderFile(target: RenderTarget, path: string, data: PreviewData) {
  target.dispose?.();
  const { body } = target;
  const bar = target.tools ?? barOf();
  if (!target.tools) {
    if (body.previousElementSibling?.matches('.preview-controls')) body.previousElementSibling.remove();
    body.before(bar);
  }
  bar.classList.add('preview-controls');
  const tools = node('div', null, 'format-tools');
  const actions = node('div', null, 'preview-actions');
  bar.replaceChildren(tools, actions);
  const current = () => bar.contains(tools) && (!target.current || target.current());
  const session: RenderTarget = { body, tools, current, locator:target.locator };
  target.dispose = () => {
    session.dispose?.();
    bar.replaceChildren();
  };
  await renderContent(session, path, data);
  if (!current()) return;
  target.detach = () => detach(path, data, true, target.locator, true);
  if (target.nativeScope && canOpenNative()) actions.append(nativeButton(target.nativeScope, current));
  actions.append(
    toolButton('在独立标签页中预览', 'newTab', () => detach(path, data, false, target.locator)),
    toolButton('在独立窗口中预览', 'newWindow', () => detach(path, data, true, target.locator)),
  );
  if (target.controls) actions.append(...target.controls);
}

// A second host panel would take the workspace lease. Open only a blank
// document, with no host bridge, scripts, file paths in URLs or server calls.
function openDocument(popup: boolean) {
  let child: Window;
  try {
    child = window.open('about:blank', '_blank', popup ? 'popup,width=1000,height=800' : '');
    if (!child || child.closed || !child.document.body) return;
    child.opener = null;
    child.document.documentElement.lang = 'zh-CN';
    for (const style of document.head.querySelectorAll('style'))
      child.document.head.append(style.cloneNode(true));
    return child;
  } catch {
    child?.close();
  }
}

function detach(path: string, data: PreviewData, popup: boolean, locator?:string, moving = false) {
  const title = path.split('/').pop();
  const child = openDocument(popup);
  if (moving && !child) return false;
  const root = node('section', null, 'preview-sheet');
  const name = node('strong', title, 'reader-name');
  name.title = path;
  const tools = barOf(), body = node('div', null, 'preview-body');
  const head = barOf(name);
  const session: RenderTarget = { body, tools, locator, current: () => detached.has(close) };
  root.append(head, tools, body);
  const dialog = child ? null : node('dialog', null, 'preview-dialog');
  let observer: MutationObserver;
  let tab: HTMLButtonElement;
  function close() {
    if (!detached.delete(close)) return;
    observer?.disconnect();
    session.dispose?.();
    tab?.remove();
    dialog?.close();
    dialog?.remove();
    if (child && !child.closed && root.isConnected) child.close();
  }
  detached.add(close);
  if (child) {
    const doc = child.document;
    doc.title = title + ' · KuroMimi';
    doc.body.append(root);
    const theme = () => {
      const host = document.documentElement;
      doc.documentElement.style.cssText = host.style.cssText;
      doc.documentElement.dataset.theme = host.dataset.theme || '';
    };
    theme();
    observer = new MutationObserver(theme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
    child.addEventListener('pagehide', close, { once: true });
    child.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  } else {
    dialog.setAttribute('aria-label', title);
    dialog.append(root);
    document.body.append(dialog);
    if (!popup) {
      dialog.classList.add('preview-tab');
      let tabs = document.querySelector<HTMLElement>('.preview-shelf');
      if (!tabs) {
        tabs = node('div', null, 'preview-shelf');
        document.querySelector('main nav').after(tabs);
      }
      tab = node('button', title);
      tab.title = path;
      tab.onclick = () => dialog.showModal();
      tabs.append(tab);
      head.append(toolButton('返回工作区', 'back', () => dialog.close()));
    } else dialog.onclose = close;
  }
  head.append(toolButton('关闭预览', 'close', close));
  dialog?.showModal();
  renderContent(session, path, data).catch(error => {
    if (session.current()) body.replaceChildren(node('p', error.message, 'error'));
  });
  return true;
}
