import {
  views,
  setProfiles,
  call,
  node,
  roleLabels,
  row,
  input,
  agy,
  ask,
  invalidatePages,
  show,
  info,
  icon,
  activate,
  locked,
  guard,
  add,
  btn,
  state,
} from './panel';
// Invitations live entirely in the host panel. Never send a link to a chat.
const teamInvites = (() => {
  const send = (action, data = {}, admin = false) =>
    call('team_panel', { action, content: JSON.stringify(data) }, admin);
  const action = (label, fn, accent = false) => {
    const b = node('button', label, accent ? 'accent' : '');
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  function dialog(title, accept) {
    const form = node('form', null, 'members');
    form.method = 'dialog';
    const cancel = action('取消', () => form.closest('dialog').close());
    const ok = node('button', accept, 'accent');
    ok.value = 'ok';
    form.append(node('h3', title));
    return { form, cancel, ok, open: () => views.explore.showForm(form, title) };
  }
  function roles(form, cap = 'full', value = 'read') {
    const options = node('div', null, 'member-options');
    for (const role of ['read', 'experiment', 'full']) {
      const item = node('label'),
        radio = node('input');
      radio.type = 'radio';
      radio.name = 'role';
      radio.value = role;
      radio.checked = role === value;
      item.append(radio, node('span', roleLabels[role]));
      options.append(item);
      if (role === cap) break;
    }
    form.append(options);
    return options;
  }
  const when = (v) =>
    new Date(v * 1000).toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  async function create() {
    const { form, cancel, ok, open } = dialog('邀请成员', '生成邀请');
    roles(form);
    const hours=input('有效小时数','24'), limit=input('设备申请上限','1');
    for(const [field, label, max] of [[hours,'有效小时数',8760],[limit,'设备申请上限',128]] as const){
      field.type='number';field.required=true;field.min='1';field.max=String(max);
      form.append(row(node('span',label),field));
    }
    form.append(row(cancel, ok));
    if (!(await open())) return;
    const v = await send('create', { role: form.elements['role'].value, hours:Number(hours.value),limit:Number(limit.value) }, true);
    const box = dialog('分享邀请', '完成'),
      line = input('邀请链接', v.link),
      hint = node('p', when(v.expires) + ' 到期');
    line.readOnly = true;
    line.onfocus = () => line.select();
    async function copy(text) {
      line.value = text;
      try {
        if (agy) {
          if (!(await AgyHost.copyText(text))) throw Error();
        } else await navigator.clipboard.writeText(text);
        hint.textContent = '已复制';
      } catch {
        line.focus();
        line.select();
        hint.textContent = '请复制已选中的内容。';
      }
    }
    box.form.append(
      line,
      hint,
      row(
        action('复制链接', () => copy(v.link)),
        action('复制邀请码', () => copy(v.code)),
        box.ok,
      ),
    );
    await box.open();
  }
  async function review(v) {
    const { form, cancel, ok, open } = dialog('审核申请', '同意');
    form.append(node('p', '设备 · ' + v.device.slice(-10)));
    roles(form, v.role, v.role);
    let reject = false;
    const deny = action('拒绝', () => {
      reject = true;
      form.closest('dialog').close('ok');
    });
    form.append(row(cancel, deny, ok));
    if (!(await open())) return;
    if (reject && !(await ask('拒绝申请？', '此设备需要新邀请才能再次申请。'))) return;
    await send(
      reject ? 'reject' : 'accept',
      { invite: v.invite, request: v.request, role: form.elements['role'].value },
      true,
    );
    invalidatePages();
    await show('Explore');
    info(reject ? '已拒绝申请。' : '已授权。');
  }
  async function access(form, list) {
    const data = await send('list', {}, true).catch(() => null);
    let next;
    const pick = (label, caption, fn) => {
      const b = action('', () => {
        next = fn;
        form.closest('dialog').close('ok');
      });
      b.append(node('span', label), node('small', caption), icon('right'));
      list.append(b);
    };
    if (data) {
      pick('邀请成员', '链接或邀请码', create);
      for (const v of data.requests)
        pick('设备 · ' + v.device.slice(-10), '待审批 · ' + roleLabels[v.role], () => review(v));
      for (const v of data.invites)
        pick(roleLabels[v.role], when(v.expires) + ' · 剩余 ' + v.remaining + ' 次 · 撤回', async () => {
          if (await ask('撤回邀请？', '未使用的邀请和待审批申请将失效。已授权成员不受影响。')) {
            await send('withdraw', { invite: v.invite }, true);
            info('已撤回邀请。');
          }
        });
    } else list.append(node('p', '邀请服务暂不可用，仍可使用公钥添加设备。'));
    return () => next;
  }
  async function enter(result) {
    if (result.state === 'handled') return;
    if (result.state === 'expired') {
      info('邀请已过期，请联系管理员重新邀请。', true);
      return;
    }
    if (result.state === 'pending') {
      info('申请已提交，获批后将自动打开工作区。');
      return;
    }
    if (result.state === 'rejected') {
      info('申请已被拒绝。', true);
      return;
    }
    const { server, workspace } = result;
    setProfiles((await call('list_servers', {}, false)).servers);
    invalidatePages();
    await activate(server, await call('panel_start', { server, workspace }, false));
    if (result.shared && result.role !== 'read')
      info('已接入阅读与同步。请完成本机 SSH 授权后在设置中连接开发环境。');
  }
  async function join(link = '') {
    const { form, cancel, ok, open } = dialog('加入工作区', '继续');
    const code = input('粘贴邀请链接或 KM 邀请码', link);
    code.autocomplete = 'off';
    code.spellcheck = false;
    code.required = true;
    code.maxLength = 400;
    form.append(code, node('p', '请只使用可信管理员发来的邀请。'), row(cancel, ok));
    if (!link && !(await open())) return;
    const value = code.value.trim();
    let v;
    try {
      v = await send('preview', { code: value });
    } catch (e) {
      if (link) info(e.message, true);
      throw e;
    }
    if (v.state === 'rejected') return enter(v);
    const box = dialog('确认工作区', v.state === 'accepted' ? '加入' : '提交申请');
    box.form.append(node('p', v.id + ' · ' + roleLabels[v.role]), node('p', v.host + ' · ' + v.workspace));
    const develop = v.role !== 'read';
    if (develop) box.form.append(node('p', '获批后将验证本机 SSH 身份。'));
    box.form.append(row(box.cancel, box.ok));
    if (await box.open()) await enter(await send('apply', { code: value, develop }));
  }
  let running = false,
    retry = 0,
    sequence = 0;
  const idle = () => !document.hidden && !locked && !document.querySelector('dialog[open]');
  async function tick(v) {
    if (!idle() || running) return;
    running = true;
    try {
      if (v.link) {
        await guard(async () => {
          if ((await send('dismiss', { code: v.link })).claimed) await join(v.link);
        });
        return;
      }
      if (v.pending?.length && Date.now() >= retry) {
        retry = Date.now() + 6000;
        const first = v.pending[sequence++ % v.pending.length];
        const r = await send('status', { id: first.id });
        if (r.state === 'accepted' && !idle()) info('申请已通过。请在切换工作区中打开。');
        if (r.state !== 'pending' && idle()) await guard(() => enter(r));
      }
    } catch (e) {
      if (retry > Date.now() && idle()) info(e.message, true);
      retry = Date.now() + 30000;
    } finally {
      running = false;
    }
  }
  function settings() {
    const holder = node('div');
    add(row(btn('加入工作区', () => join(), false, 'plus')), holder);
    if (state.shared)
      add(
        btn('连接开发环境', async () => {
          const box = dialog('连接开发环境', '连接');
          const field = input('本机 SSH 私钥路径（可选）');
          box.form.append(
            node('p', '使用已获授权的 SSH 身份。留空自动选择本机密钥。'),
            field,
            row(box.cancel, box.ok),
          );
          if (await box.open()) await enter(await send('develop', { identity: field.value.trim() }, true));
        }),
      );
    send('inbox')
      .then((v) => {
        for (const item of v.pending || []) {
          const clear = btn('移除', async () => {
            if (await ask('移除本机申请记录？', '不会撤销服务器上已提交的申请。')) {
              await send('forget', { id: item.id });
              await show('Settings');
            }
          });
          holder.append(
            row(
              node('span', item.workspace),
              btn('查看申请', async () => enter(await send('status', { id: item.id }))),
              clear,
            ),
          );
        }
      })
      .catch(() => {});
  }
  return { settings, tick, access, enter, send };
})();

export { teamInvites };
