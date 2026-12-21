import { call, state } from './panel';
// One visual indicator, fed by the panel's existing SSH snapshots and a local transfer lock.
const mimi = (() => {
  const badge = document.getElementById('mimi'),
    reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const labels = {
    boot: '启动中',
    connecting: '正在连接服务器',
    connected: '已连接',
    failed: '连接失败，请检查 SSH 连接',
    sync: '正在传输文件',
    task: '当前实验运行中',
    idle: '空闲',
  };
  let connection = '',
    boot = true,
    running = false,
    transfer = false,
    auto = false,
    manual = 0,
    epoch = 0;
  let pulse,
    gesture,
    repeat,
    poll,
    lease,
    generation = 0,
    visible = true,
    probe = false;
  const hidden = () => document.hidden || !visible;
  function play() {
    clearTimeout(gesture);
    clearTimeout(repeat);
    delete badge.dataset.gesture;
    if (hidden() || reduce.matches || badge.dataset.state !== 'idle') return;
    gesture = setTimeout(
      () => {
        badge.dataset.gesture = Math.random() < 0.5 ? 'blink' : 'twitch';
        repeat = setTimeout(play, 350);
      },
      20000 + Math.random() * 25000,
    );
  }
  function render() {
    const mode =
      connection === 'failed'
        ? 'failed'
        : boot
          ? 'boot'
          : connection || (transfer ? 'sync' : running ? 'task' : 'idle');
    if (badge.dataset.state === mode) return;
    badge.dataset.state = mode;
    badge.title = labels[mode];
    badge.setAttribute('aria-label', labels[mode]);
    play();
  }
  function link(next) {
    clearTimeout(pulse);
    connection = next;
    render();
    if (next === 'connected')
      pulse = setTimeout(
        () => {
          connection = '';
          render();
        },
        boot ? 1100 : 650,
      );
  }
  async function check() {
    clearTimeout(poll);
    if (hidden() || probe || !(auto || manual)) return;
    const scope = epoch;
    probe = true;
    try {
      const result = await call('panel_transfer', {}, true);
      if (scope === epoch && (auto || manual)) transfer = result.active;
    } catch {
      transfer = false;
    } finally {
      probe = false;
      render();
      if (!hidden() && (manual || auto)) poll = setTimeout(check, manual ? 350 : 1400);
    }
  }
  function observe(on) {
    auto = !!on;
    if (!auto && !manual) transfer = false;
    render();
    check();
  }
  function task(active) {
    clearTimeout(lease);
    running = !!active;
    if (running) lease = setTimeout(() => task(false), 5500);
    render();
  }
  function visibility() {
    badge.classList.toggle('paused', hidden());
    if (hidden()) clearTimeout(poll);
    else check();
    play();
  }
  document.addEventListener('visibilitychange', visibility);
  reduce.addEventListener('change', play);
  if (typeof IntersectionObserver !== 'undefined')
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      visibility();
    }).observe(badge);
  render();
  setTimeout(() => {
    boot = false;
    render();
  }, 500);
  return {
    task,
    observe,
    reset(on) {
      epoch++;
      manual = 0;
      transfer = false;
      task(false);
      observe(on);
    },
    frame(ok, active) {
      task(ok && active);
      if (connection === 'connecting') return;
      if (!ok) link('failed');
      else if (connection === 'failed') link('connected');
    },
    async request(name, fn) {
      const connect = ['panel_start', 'open_workspace', 'workspace_status', 'list_workspaces'].includes(name);
      const syncing = name === 'sync_outputs' || name === 'enable_sync',
        scope = epoch;
      const token = connect ? ++generation : 0;
      if (connect) link('connecting');
      if (syncing) {
        manual++;
        check();
      }
      try {
        const data = await fn();
        if (connect && token === generation) link('connected');
        if (name === 'list_experiments' && scope === epoch && data.running) {
          state.running = data.running;
          state.snapshotTime = Date.now();
          task(data.running.includes(state.experiment));
        }
        if (scope === epoch && ['enable_sync', 'disable_sync'].includes(name)) observe(name === 'enable_sync');
        return data;
      } catch (error) {
        if (connect && token === generation) link('failed');
        throw error;
      } finally {
        if (syncing && scope === epoch) {
          manual--;
          observe(auto);
        }
      }
    },
  };
})();

export { mimi };
