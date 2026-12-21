import { views, node, $, roleLabels, row, state, call, pin } from './panel';
// Panel state only. Project activity has no access to conversations.
const participation = (() => {
  const colors = ['#FF85B4', '#F4C453', '#76CF9B', '#79ADFA', '#FFFFFF'];
  const tints = ['#FCE7F0', '#FCF3DB', '#E3F6EB', '#E6F0FF', '#EFEFF1'];
  const time = new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const slot = (n) => (n === 0 ? 0 : 1 + ((n - 1) % 4));
  let data,
    scope,
    loading,
    serial = 0;
  const visits = new Map();
  function badge(n, owner = false) {
    const b = node('span', null, 'participant' + (owner ? ' creator' : ''));
    const svg = $('mimi').querySelector('svg').cloneNode(true) as SVGSVGElement;
    svg.setAttribute('aria-hidden', 'true');
    svg.querySelector('.prompt').setAttribute('stroke', colors[slot(n)]);
    b.style.setProperty('--member', colors[slot(n)]);
    b.style.setProperty('--tint', tints[slot(n)]);
    b.append(svg);
    if (n > 4) b.append(node('sup', String(n)));
    return b;
  }
  function details(t, n) {
    const m = data.members[n],
      p = t.people[n] || {};
    const label = m?.label || (n === 0 ? '管理员' : '成员 ' + String(n).padStart(2, '0'));
    const role = m?.role === 'admin' ? '管理员' : roleLabels[m?.role] || '已撤销';
    const title = [label, role === label ? '' : role, t.owner === n ? '所有者' : '', n === data.self ? '我' : '']
      .filter(Boolean)
      .join(' · ');
    return [
      title,
      p.viewed ? '最近访问  ' + time.format(p.viewed * 1000) : '',
      p.edited ? '最近编辑  ' + time.format(p.edited * 1000) : '',
    ].filter(Boolean);
  }
  function list(t, ids) {
    const form = node('form', null, 'members participation-list');
    form.method = 'dialog';
    form.append(node('h3', '参与成员'));
    const rows = node('div', null, 'member-list');
    for (const n of [...ids].reverse()) {
      const [title, ...lines] = details(t, n),
        cell = node('div');
      cell.append(node('span', title), ...lines.map((s) => node('small', s)));
      rows.append(row(badge(n, t.owner === n), cell));
    }
    form.append(rows, row(node('button', '完成')));
    return views.explore.showForm(form, '参与成员');
  }
  function paint(b) {
    const t = scope === state && data?.items?.[b.dataset.subject];
    b.hidden = !t;
    if (!t) {
      b.replaceChildren();
      b.onclick = null;
      b.removeAttribute('aria-label');
      return;
    }
    const ids = Object.keys(t.people)
      .map(Number)
      .filter((n) => n !== t.owner);
    ids.sort((a, b) => Number(!!t.people[a].edited) - Number(!!t.people[b].edited) || a - b);
    ids.push(t.owner);
    const limit = innerWidth < 385 ? 2 : innerWidth < 520 ? 3 : 5;
    const skip = ids.length > limit ? ids.length - limit + 1 : 0;
    b.replaceChildren();
    if (skip) b.append(node('span', '+' + skip, 'participant overflow'));
    for (const n of ids.slice(skip)) {
      const mark = badge(n, n === t.owner);
      mark.title = details(t, n).join('\n');
      b.append(mark);
    }
    b.setAttribute('aria-label', '参与成员 ' + ids.length + ' 人，' + details(t, t.owner)[0]);
    b.onclick = () => list(t, ids);
  }
  const repaint = () => document.querySelectorAll('button.participants').forEach(paint);
  window.addEventListener('resize', repaint);
  function group(subject) {
    const b = node('button', null, 'participants');
    b.type = 'button';
    b.dataset.subject = subject;
    paint(b);
    return b;
  }
  function reset() {
    scope = state;
    data = null;
    loading = null;
    visits.clear();
    serial++;
    views.reader.experimentFolders.update(null);
    $('mimi').style.setProperty('--member', state.isAdmin ? colors[0] : 'var(--dim)');
    repaint();
    if (state.id && state.role !== 'pending') refresh();
  }
  async function refresh(visit?: string) {
    if (!scope || scope !== state || !state.id || state.role === 'pending' || document.hidden) return;
    if (!visit && loading) return loading;
    const ticket = ++serial,
      active = scope;
    const task = call('activity_panel', visit ? { visit } : {})
      .then((next) => {
        if (
          active !== state ||
          ticket !== serial ||
          !next.items ||
          next.id !== state.id ||
          next.workspace !== pin.workspace
        )
          return;
        data = next;
        views.reader.experimentFolders.update(next);
        $('mimi').style.setProperty('--member', colors[slot(data.self)]);
        repaint();
      })
      .catch(() => {
        /* A disconnected panel keeps the last scoped snapshot. */
      });
    if (!visit) loading = task;
    await task;
    if (loading === task) loading = null;
  }
  async function visit(subject) {
    if (document.hidden) return;
    const current = state;
    if (!data?.items[subject]) await refresh();
    if (current !== state || scope !== state) return;
    const id = data?.items[subject]?.id;
    if (!id || Date.now() - (visits.get(id) || 0) < 60000) return;
    visits.set(id, Date.now());
    await refresh(id);
  }
  return { badge, group, reset, refresh, visit };
})();

export { participation };
