import { $, btn, row, node, clientName, requestTool, info, ask } from './panel';

// No remote markup or release-provided URLs run in the webview.
const desktopUpdates = (() => {
  const version = '__KUROMIMI_VERSION__';
  let data = null,
    started = false,
    timer,
    checking = false;
  const job = () => data?.job?.state;
  function render() {
    const tab = document.querySelector('nav [data-page="Settings"]');
    const available = data?.newer && job() !== 'done';
    tab.classList.toggle('has-update', !!available);
    tab.setAttribute('aria-label', available ? '设置，有新版本' : '设置');
    const box = $('updates-box');
    if (!box) return;
    const check = btn('KuroMimi ' + version, () => checkNow(true));
    check.title = '检查更新';
    check.setAttribute('aria-label', '检查更新，当前版本 ' + version);
    check.disabled = checking || job() === 'installing';
    const manual = btn('打开操作手册', () => requestTool('open_manual', {}, false), false, 'external');
    manual.title = '使用默认浏览器打开本机离线手册';
    const bar = row(check, manual);
    bar.classList.add('release-row');
    box.replaceChildren(bar);
    if (job() === 'done') {
      bar.append(node('small', '已安装 ' + data.job.version + '，请重启 ' + clientName));
      return;
    }
    if (!available) return;
    bar.append(node('small', '→ ' + data.version));
    if (job() === 'installing') bar.append(node('small', '正在安装…'));
    else if (data.ready) bar.append(btn('立即更新', upgrade, true));
    else bar.append(node('small', '暂无适用安装包'));
    if (data.notes) {
      const details = node('details');
      details.append(node('summary', '查看更新日志'), node('div', data.notes, 'release-notes'));
      box.append(details);
    }
    if (job() === 'failed') box.append(node('p', data.job.message, 'error'));
  }
  function follow() {
    clearTimeout(timer);
    render();
    if (job() === 'installing')
      timer = setTimeout(async () => {
        try {
          data.job = await requestTool('update_status', {}, false);
          follow();
        } catch {
          info('请重新打开插件确认安装状态。', true);
        }
      }, 1200);
  }
  async function checkNow(manual) {
    if (checking || job() === 'installing') return;
    checking = true;
    try {
      data = await requestTool('update_check', manual ? { mode: 'manual' } : {}, false);
      if (manual && !data.newer) info('当前已是最新版本。');
    } catch (e) {
      if (manual) info(e.message, true);
    } finally {
      checking = false;
      follow();
    }
  }
  async function upgrade() {
    const number = data.version;
    const ticket = await requestTool('update_prepare', { version: number }, false);
    if (!(await ask('更新 KuroMimi 到 ' + number + '？', '仅更新 ' + clientName + ' 插件。安装后请重启客户端。')))
      return;
    data.job = await requestTool('update_confirm', ticket, false);
    follow();
  }
  function start() {
    if (started) return;
    started = true;
    void checkNow(false);
  }
  return { start, render };
})();

export { desktopUpdates };
