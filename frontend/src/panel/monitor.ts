import {
  node,
  icon,
  agy,
  info,
  state,
  selectExperiment,
  select,
  add,
  content,
  call,
  choices,
  options,
  renderer,
} from './panel';
import { mimi } from './status';
import { participation } from './activity';

// Only SGR is accepted from a capture. Cursor movement and screen control are local.
function terminalCapture(frame) {
  const ansi = String(frame.text || '').replace(/\x1b\[[0-9;:]{0,96}m|[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, (code) =>
    code.length > 1 ? code : '',
  );
  const plain = ansi.replace(/\x1b\[[0-9;:]*m/g, '');
  const lines = plain.split('\n');
  const cols = Math.min(600, Math.max(2, frame.cols || lines.reduce((n, s) => Math.max(n, s.length), 80)));
  const cursor = frame.cursor;
  const y = cursor ? Math.max(0, lines.length - frame.rows) + cursor[1] : -1;
  const rows = Math.min(600, Math.max(1, plain.trimEnd().split('\n').length, y + 1));
  let display = '\x1b[?25l\x1b[0m\x1b[2J\x1b[H' + ansi.split('\n').slice(0, rows).join('\n') + '\x1b[0m';
  if (
    cursor &&
    Number.isInteger(y) &&
    Number.isInteger(cursor[0]) &&
    y >= 0 &&
    y < rows &&
    cursor[0] >= 0 &&
    cursor[0] < cols
  )
    display += '\x1b[' + (y + 1) + ';' + (cursor[0] + 1) + 'H\x1b[?25h';
  return { plain: plain.trimEnd(), display, cols, rows, cursorCol: cursor ? cursor[0] + 1 : 0 };
}

function processTable() {
  const box = node('div', null, 'gpu-jobs'),
    table = node('table'),
    empty = node('small');
  const columns = ['PID', 'USER', 'GPU', '%GPU', 'VRAM', '%CPU', '%MEM', 'TIME', 'SCRIPT', 'COMMAND'];
  const head = table.createTHead().insertRow(),
    body = table.createTBody();
  for (const name of columns) {
    const col = node('th', name);
    if (name === '%GPU') col.title = '该进程的 GPU 计算利用率。标注「整卡」时为全卡利用率。';
    if (name === 'VRAM') col.title = '该进程占用的显存。标注「整卡」时为全卡已用显存。';
    col.scope = 'col';
    head.append(col);
  }
  table.setAttribute('aria-label', '服务器 GPU 计算进程');
  box.append(table, empty);
  let copied = '';
  function update(rows, devices, selected) {
    const cards = new Map<number, any>((devices || []).map(d => [d.index, d]));
    function fields(job) {
      const ids: number[] = (job.devices || []).filter(id => selected == null || id === selected);
      const values = (key: string, format: (n:number) => string) => ids.map(id => {
        const sample = job.gpuUsage?.[id]?.[key];
        if (Number.isFinite(sample)) return format(sample);
        // WSL may report a GPU context without any per-process counters.
        const total = cards.get(id)?.[key];
        return Number.isFinite(total) ? '整卡 ' + format(total) : '—';
      }).join('\n') || '—';
      const sm = values('utilization', n => Math.round(n) + '%');
      const memory = values('usedMiB', n => n >= 1024 ? (n / 1024).toFixed(2) + ' GiB' : Math.round(n) + ' MiB');
      return [String(job.pid), job.user, ids.join('\n') || '—', sm, memory, job.cpu, job.mem, job.time, job.script || '—'];
    }
    const entries = rows || [];
    empty.hidden = !!entries.length;
    empty.textContent = rows == null ? '暂时无法读取 GPU 进程' : '暂无可见的 GPU 计算进程';
    const lines = [columns.join('\t')];
    const previous = new Map(Array.from(body.rows, (row) => [row.dataset.pid, row]));
    for (const [index, job] of entries.entries()) {
      const key = String(job.pid);
      let row = previous.get(key);
      if (!row) {
        row = document.createElement('tr');
        row.dataset.pid = key;
        for (const name of columns) {
          const cell = row.insertCell();
          cell.dataset.column = name;
        }
        const show = node('button', null, 'command');
        show.setAttribute('aria-expanded', 'false');
        show.onclick = () => {
          if (!window.getSelection()?.isCollapsed) return;
          show.setAttribute('aria-expanded', String(show.getAttribute('aria-expanded') !== 'true'));
        };
        row.cells[columns.length - 1].append(show);
      }
      previous.delete(key);
      if (body.rows[index] !== row) body.insertBefore(row, body.rows[index] || null);
      const values = fields(job);
      lines.push([...values.map(v => String(v).replace(/\n/g, ' / ')), job.command].join('\t'));
      values.forEach((value, i) => {
        if (row.cells[i].textContent !== String(value)) row.cells[i].textContent = value;
      });
      row.cells[0].title = (job.devices || []).map((index) => 'GPU ' + index).join(' · ');
      const button = row.cells[columns.length - 1].firstElementChild as HTMLButtonElement;
      button.title = job.script ? '展开或收起完整命令' : '未获取到启动参数，仅显示进程名';
      if (button.textContent !== job.command) {
        button.textContent = job.command;
        button.setAttribute('aria-expanded', 'false');
      }
    }
    copied = entries.length ? lines.join('\n') : '';
    previous.forEach((row) => row.remove());
  }
  return { box, update, text: () => copied };
}

function devicePanel() {
  const box = node('div', null, 'device-panel'),
    list = node('div', null, 'device-list');
  const note = node('small', null, 'gpu-note'),
    jobs = processTable();
  const titles = node('div', null, 'device-head');
  titles.append(node('span', '计算设备'), node('span', '内存 / 显存'), node('span', '利用率'));
  box.append(titles, list, note, jobs.box);
  let devices = null,
    processes = null,
    selected = null;
  const rows = new Map();
  function gauge(kind) {
    const group = node('div', null, 'gauge ' + kind);
    const label = node('span'),
      track = node('div', null, 'gauge-track'),
      fill = node('div');
    track.append(fill);
    group.append(label, track);
    return {
      group,
      set(text, value) {
        label.textContent = text;
        fill.style.width = (value == null ? 0 : Math.max(0, Math.min(100, value))) + '%';
        track.classList.toggle('unknown', value == null);
      },
    };
  }
  const cpu = node('div', null, 'gpu-row cpu-row');
  const cpuName = node('strong', 'CPU');
  const cpuIdentity = node('div', null, 'gpu-identity');
  const cpuMemory = gauge('memory'), cpuUsage = gauge('usage');
  cpuIdentity.append(cpuName);
  cpu.append(cpuIdentity, cpuMemory.group, cpuUsage.group);
  cpu.hidden = true;
  list.append(cpu);
  function makeRow(index) {
    const row = node('button', null, 'gpu-row'),
      identity = node('div', null, 'gpu-identity');
    const name = node('strong'),
      extra = node('span');
    const memory = gauge('memory'),
      usage = gauge('usage');
    identity.append(name, extra);
    row.append(identity, memory.group, usage.group);
    row.onclick = () => {
      selected = selected === index ? null : index;
      filter();
    };
    list.append(row);
    return {
      row,
      update(d) {
        const id = 'GPU ' + index,
          model = d.name.replace(/^NVIDIA\s+/, '');
        const power =
          d.power == null ? '' : Math.round(d.power) + (d.limit ? ' / ' + Math.round(d.limit) : '') + ' W';
        const parts = [d.temperature == null ? '' : Math.round(d.temperature) + ' °C', power].filter(Boolean);
        const details = [...parts, d.fan == null ? '' : '风扇 ' + Math.round(d.fan) + '%', d.state].filter(
          Boolean,
        );
        name.textContent = id + ' · ' + model;
        extra.textContent = parts.join(' · ');
        row.title = [name.textContent, ...details, '点击筛选该卡进程，再次点击显示全部'].join(' · ');
        const used = d.usedMiB,
          cap = d.totalMiB;
        const available = used != null && cap > 0;
        const text = available ? (used / 1024).toFixed(2) + ' / ' + (cap / 1024).toFixed(2) + ' GiB' : '—';
        const percent = d.utilization == null ? '—' : Math.round(d.utilization) + '%';
        memory.set(text, available ? (100 * used) / cap : null);
        usage.set(percent, d.utilization);
        row.setAttribute('aria-label', name.textContent + '，显存 ' + text + '，利用率 ' + percent + '，筛选进程');
      },
    };
  }
  function filter() {
    if (!rows.has(selected)) selected = null;
    rows.forEach(({ row }, id) => row.setAttribute('aria-pressed', String(selected === id)));
    const visible = selected == null ? processes : processes?.filter((p) => p.devices?.includes(selected));
    jobs.update(visible, devices, selected);
    return visible;
  }
  function update(data) {
    box.dataset.source = data.gpuSource || '';
    titles.title = data.gpuSource ? '硬件数据来源 · ' + data.gpuSource : '';
    const host = data.cpu;
    cpu.hidden = !host;
    if (host) {
      const used = host.usedMiB, total = host.totalMiB;
      const valid = used != null && total > 0;
      cpuMemory.set(valid ? (used / 1024).toFixed(2) + ' / ' + (total / 1024).toFixed(2) + ' GiB' : '—',
        valid ? 100 * used / total : null);
      cpuUsage.set(host.utilization == null ? '—' : host.utilization.toFixed(1) + '%', host.utilization);
      cpu.title = '服务器整体 CPU 利用率和系统内存用量';
    }
    devices = data.devices;
    processes = data.processes;
    const found = new Set();
    for (const d of devices || []) {
      found.add(d.index);
      if (!rows.has(d.index)) rows.set(d.index, makeRow(d.index));
      rows.get(d.index).update(d);
    }
    for (const [id, item] of rows)
      if (!found.has(id)) {
        item.row.remove();
        rows.delete(id);
      }
    titles.hidden = !found.size && !host;
    note.hidden = !!found.size;
    if (!found.size) note.textContent = devices == null ? '暂时无法读取设备信息' : '未检测到 NVIDIA GPU';
    filter();
  }
  function text() {
    return [titles.innerText, ...Array.from(list.children).filter((n: HTMLElement) => !n.hidden).map((n: HTMLElement) => n.innerText), jobs.text()].join(
      '\n',
    );
  }
  return { box, update, text };
}

function monitorPane(title, toggle, chooser = null) {
  const pane = node('section', null, 'terminal-pane'),
    bar = node('div', null, 'terminal-bar');
  const screen = node('div', null, 'terminal-screen'),
    host = node('div', null, 'terminal-host');
  const empty = node('small', '此会话暂无实验输出', 'terminal-empty');
  pane.setAttribute('aria-label', title);
  screen.tabIndex = 0;
  screen.setAttribute('aria-label', title + '，只读');
  const viewport = node('div', null, 'terminal-viewport');
  viewport.append(host);
  screen.append(viewport, empty);
  pane.append(bar, screen);
  let usedCols = 0;
  let term = null,
    last = null,
    writing = false,
    dragging = false,
    followTail = true,
    copyTimer;
  function action(label, glyph, fn) {
    const button = node('button');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(glyph));
    button.onclick = fn;
    return button;
  }
  const devices = chooser ? null : devicePanel();
  if (devices) {
    screen.classList.add('gpu-screen');
    screen.replaceChildren(devices.box);
  }
  const copy = action('复制内容', 'copy', async () => {
    const selection = window.getSelection();
    const picked = selection?.anchorNode && devices?.box.contains(selection.anchorNode) ? selection.toString() : '';
    const text = picked || term?.getSelection() || devices?.text() || last?.plain;
    if (!text) return;
    try {
      if (agy) {
        if (!(await AgyHost.copyText(text))) throw Error();
      } else await navigator.clipboard.writeText(text);
      copy.replaceChildren(icon('check'));
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copy.replaceChildren(icon('copy')), 1400);
    } catch {
      if (devices) {
        const range = document.createRange();
        range.selectNodeContents(devices.box);
        selection.removeAllRanges();
        selection.addRange(range);
      } else term?.selectAll();
      info('请用 ⌘C 或 Ctrl+C 复制所选内容。');
    }
  });
  copy.classList.add('copy-action');
  const expand = action('放大', 'expand', () => toggle(pane));
  bar.append(chooser || node('span', title), copy, expand);
  bar.ondblclick = (e) => {
    if (!(e.target as Element).closest('button')) toggle(pane);
  };
  function zoom(target) {
    pane.hidden = !!target && target !== pane;
    const label = target ? '恢复' : '放大';
    expand.title = label;
    expand.setAttribute('aria-label', label);
    expand.replaceChildren(icon(target ? 'restore' : 'expand'));
  }
  if (devices) {
    const reset = () => {
      devices.update({ devices: [], processes: [] });
      copy.disabled = true;
    };
    return {
      pane,
      reset,
      zoom,
      appearance() {},
      render(data) {
        devices.update(data);
        copy.disabled = !data.cpu && !data.devices?.length && !data.processes?.length;
      },
      dispose() {
        clearTimeout(copyTimer);
        reset();
      },
    };
  }
  function appearance() {
    if (!term) return;
    const style = getComputedStyle(screen);
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    const dark = agy
      ? AgyHost.isDark()
      : scheme === 'dark' || (scheme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    term.options.fontFamily = style.fontFamily;
    term.options.theme = {
      foreground: style.color,
      background: style.backgroundColor,
      cursor: style.color,
      selectionBackground: dark ? '#425570' : '#c6defb',
      ...(dark
        ? {
            black: '#767676',
            blue: '#79adff',
            cyan: '#6bcdd7',
            green: '#7bd79c',
            red: '#ff8080',
            yellow: '#f6cb75',
          }
        : {
            black: '#232426',
            red: '#b42318',
            green: '#16733c',
            yellow: '#915c08',
            blue: '#215cac',
            magenta: '#963b9d',
            cyan: '#08727e',
            white: '#565962',
            brightBlack: '#656970',
            brightRed: '#ce3428',
            brightGreen: '#16803e',
            brightYellow: '#996100',
            brightBlue: '#2669c8',
            brightMagenta: '#a542a8',
            brightCyan: '#007485',
            brightWhite: '#333538',
          }),
    };
    fit();
  }
  function atEnd() {
    return screen.scrollHeight - screen.scrollTop - screen.clientHeight < 6;
  }
  screen.onscroll = () => {
    if (screen.clientHeight && !writing) followTail = atEnd();
  };
  // Work from rendered cells, including wide glyphs and the cursor. A remote
  // pane can be much wider than its output, especially for short log lines.
  function occupiedColumns() {
    const buffer = term.buffer.active;
    let end = 0;
    for (let row = 0; row < term.rows; row++) {
      const line = buffer.getLine(row);
      if (!line) continue;
      for (let col = term.cols - 1; col >= end; col--) {
        const cell = line.getCell(col);
        if (cell && (cell.getChars().trim() || !cell.isBgDefault() || cell.isInverse())) {
          end = Math.min(term.cols, col + cell.getWidth());
          break;
        }
      }
      if (end === term.cols) break;
    }
    return Math.max(1, end, last.cursorCol);
  }
  // Keep terminal cells at their natural width. Only the local viewport scrolls.
  function fit() {
    if (!term || !screen.clientWidth || !last) return;
    const style = getComputedStyle(screen);
    const width = screen.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (width <= 0) return;
    const grid = host.querySelector<HTMLElement>('.xterm-screen');
    if (!grid?.offsetWidth) return;
    const cell = grid.offsetWidth / term.cols;
    const natural = Math.ceil(cell * (usedCols || term.cols));
    viewport.style.width = Math.max(width, natural) + 'px';
    // Align the first visible row at the tail rather than clipping half a line.
    const height = screen.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const line = grid.offsetHeight / term.rows;
    viewport.style.paddingBottom = (line && height > 0 && grid.offsetHeight > height ? height % line : 0) + 'px';
    if (followTail) screen.scrollTop = screen.scrollHeight;
  }
  let fitRequest;
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(fitRequest);
    fitRequest = requestAnimationFrame(fit);
  });
  resize.observe(screen);
  // Font loading and display-density changes can also resize the grid itself.
  resize.observe(host);
  function open(capture) {
    term = new globalThis.Terminal({
      cols: capture.cols,
      rows: capture.rows,
      disableStdin: true,
      scrollback: 0,
      convertEol: true,
      cursorBlink: false,
      cursorStyle: 'bar',
      cursorInactiveStyle: 'bar',
      cursorWidth: 1,
      fontSize: 13,
      lineHeight: 1.3,
      minimumContrastRatio: 3,
      linkHandler: null,
      allowProposedApi: false,
    });
    term.open(host);
    term.textarea.readOnly = true;
    term.textarea.setAttribute('aria-label', title + '，只读');
    term.attachCustomKeyEventHandler((e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        term?.selectAll();
      }
      return false;
    });
    appearance();
  }
  for (const event of ['paste', 'drop', 'beforeinput'])
    screen.addEventListener(
      event,
      (e) => {
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );
  screen.addEventListener('wheel', (e) => e.stopPropagation(), { capture: true, passive: true });
  host.onpointerdown = (e) => {
    if (e.button === 0) dragging = true;
  };
  function release() {
    dragging = false;
  }
  window.addEventListener('blur', release);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  function reset() {
    release();
    term?.dispose();
    term = null;
    last = null;
    writing = false;
    followTail = true;
    usedCols = 0;
    viewport.style.width = '';
    viewport.style.paddingBottom = '';
    host.replaceChildren();
    viewport.hidden = false;
    empty.hidden = false;
    copy.disabled = true;
    screen.scrollTop = screen.scrollLeft = 0;
  }
  function render(frame, reason?) {
    const hasTerminal = !!String(frame?.text || '').replace(/\x1b\[[0-9;:]*m/g, '').trim();
    if (!hasTerminal && term) reset();
    if (!hasTerminal) {
      viewport.hidden = true;
      empty.hidden = false;
      copy.disabled = true;
      empty.textContent = reason ?? '此会话暂无实验输出';
      return;
    }
    viewport.hidden = false;
    if (writing || dragging || term?.hasSelection()) return;
    const capture = terminalCapture(frame);
    if (last?.display === capture.display && last.cols === capture.cols && last.rows === capture.rows) return;
    const follow = followTail;
    const top = screen.scrollTop,
      left = screen.scrollLeft;
    last = capture;
    empty.hidden = true;
    copy.disabled = !last.plain;
    writing = true;
    if (!term) open(capture);
    if (term.cols !== capture.cols || term.rows !== capture.rows) term.resize(capture.cols, capture.rows);
    fit();
    const active = term;
    active.write(capture.display, () => {
      if (term !== active) return;
      usedCols = occupiedColumns();
      fit();
      writing = false;
      screen.scrollTop = follow ? screen.scrollHeight : top;
      screen.scrollLeft = left;
    });
  }
  reset();
  return {
    pane,
    render,
    reset,
    appearance,
    zoom,
    dispose() {
      resize.disconnect();
      cancelAnimationFrame(fitRequest);
      clearTimeout(copyTimer);
      window.removeEventListener('blur', release);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      reset();
    },
  };
}

function mountMonitor(scope, deliberate = false) {
  const status = node('small', null, 'monitor-status');
  const stack = node('div', null, 'monitor-stack'),
    split = node('div', null, 'terminal-split');
  let selected = state.experiment || '',
    known = '',
    revision = 0,
    timer,
    disposed = false,
    busy = false,
    visible = false,
    online = true;
  let gpuTimer,
    gpuBusy = false,
    gpuRevision = 0;
  function selectSession(name) {
    if (selected === name) return;
    selectExperiment(name);
    state.monitorTab = selected = name;
    deliberate = true;
    restart();
  }
  const chooser = select({}, '', selectSession, '会话');
  status.setAttribute('role', 'status');
  const panes = [monitorPane('计算资源', toggle), monitorPane('终端', toggle, chooser)];
  stack.append(panes[0].pane, split, panes[1].pane);
  stack.hidden = true;
  add(status, stack);
  const pane = content;
  let ratio = 50,
    automatic = true;
  function toggle(pane) {
    const full = stack.classList.toggle('zoom');
    panes.forEach((p) => p.zoom(full ? pane : null));
    split.hidden = full;
    if (!full) balance();
  }
  split.tabIndex = 0;
  split.setAttribute('role', 'separator');
  split.setAttribute('aria-orientation', 'horizontal');
  split.setAttribute('aria-label', '调整上下终端高度');
  split.setAttribute('aria-valuemin', '20');
  split.setAttribute('aria-valuemax', '80');
  function move(value, auto = false) {
    automatic = auto;
    ratio = Math.max(20, Math.min(80, Math.round(value)));
    stack.style.setProperty('--top', ratio + 'fr');
    stack.style.setProperty('--bottom', 100 - ratio + 'fr');
    split.setAttribute('aria-valuenow', String(ratio));
  }
  // Give unused GPU space to the terminal until the user moves the divider.
  const gpuTable = stack.querySelector<HTMLElement>('.device-panel');
  const gpuBar = stack.querySelector<HTMLElement>('.terminal-bar');
  function balance() {
    if (!automatic || stack.hidden || stack.classList.contains('zoom')) return;
    const height = stack.clientHeight - split.offsetHeight;
    if (height > 0)
      move(Math.min(50, Math.ceil((100 * (gpuBar.offsetHeight + gpuTable.offsetHeight + 8)) / height)), true);
  }
  // Rebalance on viewport changes, not on each process update or expanded command.
  let layoutRequest;
  const layout = new ResizeObserver(() => {
    cancelAnimationFrame(layoutRequest);
    layoutRequest = requestAnimationFrame(balance);
  });
  layout.observe(stack);
  move(50, true);
  split.onpointerdown = (e) => {
    if (e.button === 0) {
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
    }
  };
  split.onpointermove = (e) => {
    if (!split.hasPointerCapture(e.pointerId)) return;
    const rect = stack.getBoundingClientRect();
    move((100 * (e.clientY - rect.top)) / rect.height);
  };
  split.ondblclick = () => {
    automatic = true;
    balance();
  };
  split.onkeydown = (e) => {
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      move({ ArrowUp: ratio - 4, ArrowDown: ratio + 4, Home: 20, End: 80 }[e.key]);
    }
  };
  function reveal() {
    stack.hidden = false;
    status.textContent = '';
    status.className = 'monitor-status';
  }
  function scheduleGpu(delay = 0) {
    clearTimeout(gpuTimer);
    if (active() && !gpuBusy) gpuTimer = setTimeout(pollGpu, delay);
  }
  async function pollGpu() {
    if (!active() || gpuBusy) return;
    gpuBusy = true;
    const token = gpuRevision;
    let delay = 1400;
    try {
      const data = await call('monitor_frame', { ...scope, component: 'gpu' }, false);
      if (!active() || token !== gpuRevision) return;
      const initial = !panes[0].pane.dataset.initialized;
      reveal();
      panes[0].render(data);
      if (initial) {
        panes[0].pane.dataset.initialized = 'true';
        balance();
      }
    } catch {
      if (!active() || token !== gpuRevision) return;
      reveal();
      panes[0].render({ devices: null, processes: null });
      delay = 3500;
    } finally {
      gpuBusy = false;
      scheduleGpu(token === gpuRevision ? delay : 0);
    }
  }
  function active() {
    return !disposed && !pane.hidden && visible && online && !document.hidden;
  }
  function schedule(delay = 0) {
    clearTimeout(timer);
    if (active() && !busy) timer = setTimeout(poll, delay);
  }
  function restart() {
    revision++;
    panes[1].reset();
    info('');
    schedule();
  }
  function updateChoices(names, value) {
    const key = JSON.stringify([names, value]);
    if (key === known && chooser.value === value) return;
    const items = choices(names);
    if (value && names.length && !names.includes(value)) items[value] = value + ' · 目录已移除';
    known = key;
    options(chooser, items, value);
    if (!names.length) {
      chooser.disabled = true;
      chooser.options[0].text = '暂无实验';
      chooser.title = '当前工作区没有实验目录';
    }
  }
  async function poll() {
    if (!active() || busy) return;
    const token = revision;
    let delay = 1400;
    busy = true;
    if (stack.hidden) status.classList.add('connecting');
    try {
      const data = await call(
        'monitor_frame',
        { ...scope, component: 'terminal', ...(selected ? { experiment: selected } : {}) },
        false,
      );
      if (!active() || revision !== token) return;
      reveal();
      const names = data.experiments;
      if (!selected) {
        state.monitorTab = selected = data.experiment || '';
        selectExperiment(selected);
      }
      mimi.frame(data.connected, data.experiment === selected && data.running);
      updateChoices(names, selected);
      const current = data.tasks?.find(t => t.id === data.pane);
      if (!names.length || !names.includes(selected)) {
        panes[1].render(null, names.length ? '实验目录已变化，请重新选择。' : '');
        return;
      }
      if (!data.connected) {
        panes[1].render(null, '终端连接暂时中断，正在重连。');
        delay = 3000;
        return;
      }
      if (deliberate) {
        deliberate = false;
        void participation.visit('e:' + selected);
      }
      if (!data.selected) {
        panes[1].render(null, '此实验尚无 tmux 终端。');
        return;
      }
      if (data.selected !== selected || data.experiment !== selected) throw Error('session');
      const frame = data.frames.find((f) => !f.gpu);
      if (frame && current?.finished) {
        // tmux 3.2 moves the previous screen to history and pads the exit notice.
        // Collapse only that gap; never move the viewport to a dead cursor.
        frame.cursor = null;
        frame.text = frame.text.replace(/(?:\n[ \t]*){3,}(?=(?:\x1b\[[\d:;]*m)*Pane is dead\b)/g, '\n');
      }
      if (frame) await renderer('terminal');
      if (active() && revision === token) panes[1].render(frame);
    } catch (error) {
      if (!active() || revision !== token) return;
      mimi.frame(false, false);
      reveal();
      delay = 3500;
      panes[1].render(null, '终端连接暂时中断，正在重连。');
    } finally {
      busy = false;
      schedule(revision === token ? delay : 0);
    }
  }
  const visibility = () => {
    revision++;
    gpuRevision++;
    schedule();
    scheduleGpu();
  };
  const hide = () => {
      online = false;
      visibility();
    },
    show = () => {
      online = true;
      visibility();
    };
  const observer = new IntersectionObserver(([entry]) => {
    if (visible !== entry.isIntersecting) {
      visible = entry.isIntersecting;
      visibility();
    }
  });
  observer.observe(pane);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const appearance = () => panes.forEach((p) => p.appearance());
  scheme.addEventListener('change', appearance);
  return {
    appearance,
    select: selectSession,
    pause: hide,
    resume: show,
    dispose() {
      disposed = true;
      revision++;
      gpuRevision++;
      clearTimeout(timer);
      clearTimeout(gpuTimer);
      observer.disconnect();
      layout.disconnect();
      cancelAnimationFrame(layoutRequest);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      scheme.removeEventListener('change', appearance);
      panes.forEach((p) => p.dispose());
    },
  };
}

export { mountMonitor };
