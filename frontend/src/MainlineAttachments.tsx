import { createSignal } from 'solid-js';
import { FileChoice } from './FileChoice';
import { chooseFiles, controlIcon, showActions } from './controls';
import { uploadPublication, type PublicationFile } from './publicationUpload';
import type { HostBridge } from './types';

type Change = 'add' | 'replace' | 'rename' | 'delete';

export function MainlineAttachments(props: {
  bridge: HostBridge;
  version: number;
  revision: string;
  editable: boolean;
  names: string[];
  preview: string;
  pick: (path: string) => void;
  reload: () => Promise<void>;
}) {
  const { bridge } = props;
  const [menu, setMenu] = createSignal(false);
  const [rename, setRename] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const selected = () => props.names.find(n => props.preview === 'attachments/' + n) || '';
  let input!: HTMLInputElement;
  let replacing = '';
  const choose = (source = '') => {
    setMenu(false);
    replacing = source;
    chooseFiles(input, '', !source);
  };
  const change = (op: Change, source = '', target = '', uploads: File[] = []) => {
    setMenu(false);
    if (busy() || !props.editable) return;
    const state = bridge.getState();
    const { version, revision } = props;
    const current = () => input.isConnected && bridge.getState() === state && props.revision === revision;
    setBusy(true);
    void bridge.guard(async () => {
      const files: Record<string, PublicationFile> = Object.create(null);
      for (const file of uploads) {
        const name = source || file.name;
        if (Object.hasOwn(files, name)) throw Error('请勿重复添加同名附件。');
        files[name] = await uploadPublication(file, content => {
          if (!current()) throw Error('主线已切换，请重新选择。');
          return bridge.call('explore_prepare', { id: state.id, action: 'upload', content });
        });
      }
      if (!current()) throw Error('主线已切换，请重新选择。');
      const receipt = await bridge.call('explore_prepare', {
        id: state.id, action: 'attachments',
        content: JSON.stringify({ version, revision, change: op, source, target, files }),
      });
      const label = { add: '添加', replace: '替换', rename: '重命名', delete: '删除' }[op];
      const detail = op === 'add' ? Object.keys(files).join('、')
        : op === 'replace' ? '用「' + uploads[0].name + '」的内容覆盖「' + source + '」，保留原附件名。'
        : op === 'rename' ? source + ' → ' + target
        : '将从当前版永久删除「' + source + '」，历史版本不受影响。';
      if (!current() || !(await bridge.ask('确认' + label + '主线 ' + version + ' 的附件？', detail)) || !current()) {
        if (bridge.getState() === state)
          await bridge.call('explore_prepare', { id: state.id, action: 'cancel', content: receipt.ticket }).catch(() => {});
        return;
      }
      const result = await bridge.call('explore_confirm', { id: state.id, ...receipt });
      if (current()) {
        setRename('');
        props.pick(op === 'delete' ? '' : 'attachments/' + (target || source || uploads[0].name));
        await props.reload();
      }
      if (result?.contextWarning) bridge.info(result.contextWarning, true);
    }).finally(() => setBusy(false));
  };

  return <>
    <div class="km-row-inline" aria-busy={busy()}>
      <FileChoice title="选择主线附件" files={props.names.map(label => ({path:'attachments/' + label, label}))}
        value={props.preview} onPick={path => { setRename(''); props.pick(path); }} />
      {props.editable && <>
        <input hidden type="file" ref={input} onChange={e => {
          const uploads = Array.from(e.currentTarget.files || []);
          if (uploads.length) change(replacing ? 'replace' : 'add', replacing, '', uploads);
        }} />
        <button type="button" class="km-icon-btn" disabled={busy()} title="添加主线附件" aria-label="添加主线附件"
          onClick={() => choose()}>{controlIcon('plus')}</button>
        {selected() && <div class="km-inline-menu-wrap">
          <button type="button" class="km-icon-btn" disabled={busy()} title="管理附件" aria-label="管理附件"
            onClick={() => setMenu(!menu())}>{controlIcon('more')}</button>
          {menu() && <div class="menu exp-actions" ref={el => queueMicrotask(() => {
            if (el.isConnected) showActions(el.previousElementSibling as HTMLElement, el, () => setMenu(false));
          })}>
            <button type="button" onClick={() => choose(selected())}>替换附件</button>
            <button type="button" onClick={() => { setMenu(false); setRename(selected()); }}>重命名附件</button>
            <button type="button" onClick={() => change('delete', selected())}>删除附件</button>
          </div>}
        </div>}
      </>}
    </div>
    {rename() && <form class="km-write-row" onSubmit={e => {
      e.preventDefault();
      const target = (e.currentTarget.elements.namedItem('filename') as HTMLInputElement).value.trim();
      if (target && target !== rename()) change('rename', rename(), target);
    }}>
      <input name="filename" aria-label="新附件名" required value={rename()}
        ref={el => queueMicrotask(() => { el.focus(); el.select(); })} />
      <button type="button" onClick={() => setRename('')}>取消</button>
      <button type="submit" disabled={busy()}>重命名</button>
    </form>}
  </>;
}
