import {
  content,
  checks,
  state,
  node,
  backgroundChecks,
  pin,
  call,
  invalidatePages,
  info,
  btn,
  layoutAdvice,
  ask,
} from './panel';

// Keep the existing inline disclosure. Only poll a pending local analysis.
const plans = new WeakMap();
function recheckLayout(open = true, retry = false) {
  const target = content.querySelector<HTMLDetailsElement & { occamSkipped: Set<string> }>('.check-issues');
  if (!target) return;
  checks.delete(state);
  plans.delete(state);
  target.occamSkipped = new Set();
  target.open = open;
  target.hidden = false;
  target.replaceChildren(node('summary', '结构检查'));
  backgroundChecks(target, retry);
}
function drawLayout(target, current, diagnostics, check) {
  const active = () => target.isConnected && current === state && checks.get(current) === check;
  if (!active()) return;
  const plan = plans.get(current);
  const rows = plan?.issues.filter((r) => r.state !== 'ignored') || [];
  const count = diagnostics.length + rows.length;
  const scope = { ...pin, id: current.id, ticket: plan?.ticket };
  const ready = rows.filter((r) => r.state === 'ready');
  const pending = rows.some((r) => r.state === 'pending');
  const retryable = plan?.issues.some((r) => ['review', 'failed', 'ignored'].includes(r.state));
  const history = Object.entries(plan?.history || {});
  target.replaceChildren();
  target.hidden = !count && !target.open;
  if (target.hidden) return;
  target.classList.toggle(
    'urgent',
    diagnostics.some(([level]) => level === '检查未完成'),
  );
  target.append(node('summary', count ? count + ' 项建议' : '结构正常'));
  for (const [label, detail, advice] of diagnostics) {
    target.append(node('strong', label), node('pre', detail), node('p', advice));
  }
  const skipped = (target.occamSkipped ??= new Set());
  const selected = new Set(ready.filter((r) => !skipped.has(r.path)).map((r) => r.id));
  async function commit(action, extra) {
    if (!active()) return;
    try {
      const result = await call('layout_confirm', { ...scope, action, confirm: action, ...extra }, false);
      if (!active()) return;
      invalidatePages();
      recheckLayout();
      info((action === 'undo' ? '已撤销 ' : '已整理 ') + result.count + ' 个文件。');
    } catch (e) {
      if (active()) recheckLayout();
      throw e;
    }
  }
  const apply = btn('确认整理', () => commit('apply', { arguments: [...selected] }), true);
  const update = () => {
    apply.disabled = !selected.size;
    apply.textContent = '确认整理 · ' + selected.size;
  };
  if (ready.length) {
    target.append(node('strong', plan.client + ' 建议移动'));
    for (const r of ready) {
      const label = node('label', null, 'occam-choice'),
        box = node('input');
      box.type = 'checkbox';
      box.checked = selected.has(r.id);
      box.onchange = () => {
        if (box.checked) {
          selected.add(r.id);
          skipped.delete(r.path);
        } else {
          selected.delete(r.id);
          skipped.add(r.path);
        }
        update();
      };
      label.append(box, node('pre', r.path + '\n→ ' + r.target));
      target.append(label);
    }
    update();
    target.append(
      apply,
      btn('忽略所选', async () => {
        if (!active() || !selected.size) return;
        const next = await call('layout_ignore', { ...scope, arguments: [...selected] }, false);
        if (active()) {
          plans.set(current, next);
          drawLayout(target, current, diagnostics, check);
        }
      }),
    );
  }
  if (pending) target.append(node('p', plan.client + ' 正在只读分析…'));
  for (const r of rows) {
    if (['ready', 'pending'].includes(r.state)) continue;
    const [label, , advice] = layoutAdvice(r.path + '  [' + r.reason + ']')[0] || [
      '建议核对',
      '',
      '请核对文件用途。',
    ];
    const message = r.conflict
      ? '多个文件将写入同一位置，保留原位。'
      : r.referenced
        ? '发现引用或无法排除依赖，保留原位。'
        : r.state === 'review'
          ? '归属不明确，保留原位。'
          : r.state === 'failed'
            ? plan.client + ' 分析未完成。请检查本机 CLI 和登录状态。'
            : r.reason.startsWith('missing ')
              ? '写入或运行前将自动补齐。'
              : advice;
    target.append(node('strong', label), node('pre', r.path), node('p', message));
  }
  for (const [experiment, moves] of history) {
    const undo = btn('撤销上次整理 · ' + experiment, async () => {
      const paths = (moves as { source: string; target: string }[])
        .map((m) => m.source + ' → ' + m.target)
        .join('\n');
      if (await ask('撤销「' + experiment + '」的上次整理？', paths)) await commit('undo', { experiment });
    });
    target.append(undo);
  }
  target.append(btn('重新检查', () => recheckLayout()));
  if (retryable) target.append(btn('重新分析', () => recheckLayout(true, true)));
  if (pending) {
    clearTimeout(target.occamTimer);
    target.occamTimer = setTimeout(async () => {
      if (!active()) return;
      try {
        const updated = await call('layout_history', scope, false);
        if (!active()) return;
        plans.set(current, updated);
        drawLayout(target, current, diagnostics, check);
      } catch (e) {
        if (active()) target.append(node('p', e.message));
      }
    }, 1600);
  }
}

export { recheckLayout, plans, drawLayout };
