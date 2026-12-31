import { displayHeader, terminalProgress } from './progress';
import { journalView } from './journal';
import { FitAddon } from '@xterm/addon-fit';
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

// Style only unformatted logs. A program's own colors can span line breaks.
function highlightLog(lines: string[]) {
  const paint = (color: string, word: string) => '\x1b[' + color + 'm' + word + '\x1b[0m';
  let styled = false;
  return lines.map(line => {
    if (line.includes('\x1b[')) {
      for (const m of line.matchAll(/\x1b\[([\d;:]*)m/g)) styled = !/^(?:0;)*0?$/.test(m[1]);
      return line;
    }
    if (styled) return line;
    if (line.startsWith('── ')) {
      line = displayHeader(line);
      if (line.startsWith('── Done · ')) return paint('32', line);
      if (line.startsWith('── Failed or interrupted · ')) return paint('31', line);
      return paint('1;35', line);
    }
    if (/^\[DONE\]/.test(line)) return paint('32', line);
    if (/^\[(?:NOW|RUN)\]/.test(line)) return paint('36', line);
    if (/^\s*(?:={3,}|-{3,})\s*\S/.test(line)) return paint('1;35', line);
    if (/\b(?:error|exception|failed|fatal|traceback)\b/i.test(line)) return paint('31', line);
    if (/\b(?:warning|warn|deprecated|ignored|not valid)\b/i.test(line)) return paint('33', line);
    return line.replace(
      /^\[[^\]\n]{1,32}\]|\b\d{1,3}%\|[^|\n]*\||(?:^|(?<=\s))[/~][^\s]+|\b(?:ready|verified|saved|done|completed|success)\b/gi,
      word => paint(word.startsWith('[') ? '34' : word.includes('%|') ? '36' : /^[~/]/.test(word) ? '94' : '32', word),
    );
  }).join('\n');
}

// Reserve enough rows for wide characters and a wrap before a double-width cell.
// xterm determines the exact row count after writing the capture.
function logRows(text: string, cols: number) {
  let rows = 0;
  for (const line of text.split('\n')) {
    const wide = line.match(/[^\x00-\x7f]/g)?.length || 0;
    rows += Math.max(1, Math.ceil((line.length + wide) / (wide ? cols - 1 : cols)));
    if (rows >= 600) return 600;
  }
  return rows;
}

// Only SGR is accepted from a capture. Cursor movement and screen control are local.
function terminalCapture(frame) {
  const ansi = String(frame.text || '').replace(/\x1b\[[0-9;:]{0,96}m|[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, (code) =>
    code.length > 1 ? code : '',
  );
  const plain = ansi.replace(/\x1b\[[0-9;:]*m/g, '');
  const lines = plain.split('\n');
  const cols = Math.min(600, Math.max(2, frame.cols || lines.reduce((n, s) => Math.max(n, s.length), 80)));
  const cursor = frame.reflow ? null : frame.cursor;
  const y = cursor ? Math.max(0, lines.length - frame.rows) + cursor[1] : -1;
  const rows = Math.min(600, Math.max(1, plain.trimEnd().split('\n').length, y + 1));
  const source = ansi.split('\n').slice(0, rows);
  const content = frame.reflow ? highlightLog(source) : source.join('\n');
  let display = '\x1b[?25l\x1b[0m\x1b[2J\x1b[H' + content + '\x1b[0m';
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
  return { frame, plain: plain.trimEnd(), display, cols, rows, cursorCol: cursor ? cursor[0] + 1 : 0 };
}

async function copyText(text: string) {
  if (agy) {
    if (!(await AgyHost.copyText(text))) throw Error();
  } else await navigator.clipboard.writeText(text);
}

function processTable() {
  const box = node('div', null, 'gpu-jobs'),
    table = node('table'),
    empty = node('small');
  const columns = ['PID', 'USER', 'GPU', 'GPU%', 'VRAM', 'CPU%', 'MEM%', 'TIME', 'SCRIPT'];
  const head = table.createTHead().insertRow(),
    body = table.createTBody();
  for (const name of columns) {
    const col = node('th', name);
    if (name === 'GPU%' || name === 'VRAM') col.title = '按 GPU 编号顺序显示进程数据，— 表示无法获取';
    col.scope = 'col';
    head.append(col);
  }
  table.setAttribute('aria-label', '服务器 GPU 计算进程');
  box.append(table, empty);
  let copied = '';
  const keyOf = job => job.pid + ':' + (job.started ?? '');
  const expanded = new Set<string>();
  const cache = new Map<string, HTMLTableRowElement>();
  function disclosure() {
    const button = node('button', null, 'disclosure');
    button.append(icon('right'), node('span'));
    return button;
  }
  function commandBlock(cell: HTMLTableCellElement, command: string) {
    if (!cell.firstChild) {
      cell.colSpan = columns.length;
      const code = node('code'), copy = node('button');
      copy.title = '复制命令';
      copy.setAttribute('aria-label', copy.title);
      copy.append(icon('copy'));
      copy.onclick = async () => {
        try {
          await copyText(code.textContent);
          copy.replaceChildren(icon('check'));
          setTimeout(() => copy.replaceChildren(icon('copy')), 1200);
        } catch {
          const range = document.createRange();
          range.selectNodeContents(code);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
          info('请用 ⌘C 或 Ctrl+C 复制所选内容。');
        }
      };
      const block = node('div', null, 'command-block');
      block.append(code, copy);
      cell.append(block);
    }
    const code = cell.querySelector('code');
    if (code.textContent !== command) code.textContent = command;
  }
  function update(rows, selected) {
    const entries = rows || [];
    const top = box.scrollTop;
    const deviceIds = job => (job.devices || []).filter(id => selected == null || id === selected);
    function fields(job) {
      const ids: number[] = deviceIds(job);
      const values = (key: string, format: (n: number) => string) => {
        const samples = ids.map(id => job.gpuUsage?.[id]?.[key]);
        return samples.some(Number.isFinite)
          ? samples.map(v => Number.isFinite(v) ? format(v) : '—').join(', ')
          : '—';
      };
      return [job.pid, job.user, ids.join(', ') || '—',
        values('utilization', n => Math.round(n) + '%'),
        values('usedMiB', n => n >= 1024 ? (n / 1024).toFixed(2) + ' GiB' : Math.round(n) + ' MiB'),
        job.cpu, job.mem, job.time, job.script || job.command || '—'].map(String);
    }
    table.hidden = !entries.length;
    empty.hidden = rows != null;
    empty.textContent = rows == null ? '暂时无法读取 GPU 进程' : '';
    box.hidden = rows != null && !entries.length;
    const lines = [[...columns, 'COMMAND'].join('\t')];
    const used = new Set<string>();
    let index = 0;
    let showColumns = false;
    function row(key: string, cls: string, count = 1) {
      used.add(key);
      let tr = cache.get(key);
      if (!tr) {
        tr = node('tr');
        for (let i = 0; i < count; i++) tr.insertCell();
        cache.set(key, tr);
      }
      tr.className = cls;
      if (body.rows[index] !== tr) body.insertBefore(tr, body.rows[index] || null);
      index++;
      return tr;
    }
    function toggle(button: HTMLButtonElement, key: string, text: string) {
      button.setAttribute('aria-expanded', String(expanded.has(key)));
      if (button.lastChild.textContent !== text) button.lastChild.textContent = text;
      button.onclick = () => {
        if (expanded.has(key)) expanded.delete(key);
        else expanded.add(key);
        update(rows, selected);
      };
    }
    function process(job, hidden: boolean, child: boolean) {
      const key = keyOf(job);
      const tr = row(key, child ? 'process child' : 'process', columns.length);
      tr.hidden = hidden;
      if (!hidden) showColumns = true;
      tr.dataset.pid = job.pid;
      const values = fields(job);
      lines.push([...values, job.command].join('\t'));
      columns.forEach((name, i) => {
        const cell = tr.cells[i];
        cell.dataset.column = name;
        if (name === 'SCRIPT' && job.script && job.command) {
          let show = cell.querySelector('button');
          if (!show) {
            show = disclosure();
            show.classList.add('command');
            cell.replaceChildren(show);
          }
          toggle(show, key, values[i]);
          show.title = values[i] + ' · 展开或收起完整命令';
        } else {
          if (cell.firstElementChild || cell.textContent !== values[i]) cell.textContent = values[i];
          cell.title = values[i];
        }
      });
      if (!job.script || !job.command) expanded.delete(key);
      if (expanded.has(key)) {
        const detail = row('cmd:' + key, 'command-detail');
        detail.hidden = hidden;
        commandBlock(detail.cells[0], job.command);
      }
    }
    // Use a confirmed parent PID and its start time. Never group by a Python
    // executable, script basename, user name or device alone.
    const groups = new Map<string, any[]>();
    const parents = new Map(entries.map(job => [keyOf(job), job] as const));
    for (const job of entries) {
      if (!job.task) continue;
      const key = keyOf(job.task);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(job);
    }
    const rendered = new Set<string>();
    for (const job of entries) {
      const id = keyOf(job.task || job);
      const children = groups.get(id);
      if (!children) {
        process(job, false, false);
        continue;
      }
      if (rendered.has(id)) continue;
      rendered.add(id);
      const task = children[0].task;
      const parent = parents.get(id);
      const members = parent ? [parent, ...children] : children;
      const devices = [...new Set(members.flatMap(deviceIds))].join(', ');
      if (!parent) lines.push([task.pid, job.user, devices, '—', '—', '—', '—', '—', task.script, task.command].join('\t'));
      const key = 'group:' + id;
      const cell = row(key, 'task-group').cells[0];
      cell.colSpan = columns.length;
      if (!cell.firstChild) cell.append(disclosure(), node('span'));
      const button = cell.querySelector('button');
      toggle(button, key, task.script);
      const summary = children.length + ' 个子进程 · PID ' + task.pid + (devices ? ' · GPU ' + devices : '');
      if (cell.lastChild.textContent !== summary) cell.lastChild.textContent = summary;
      button.setAttribute('aria-label', task.script + '，' + summary);
      const open = expanded.has(key);
      if (!parent && open) commandBlock(row('task:' + id, 'command-detail').cells[0], task.command);
      for (const member of members) process(member, !open, true);
    }
    table.tHead.hidden = !showColumns;
    for (const [key, tr] of cache) {
      if (used.has(key)) continue;
      expanded.delete(key);
      tr.remove();
      cache.delete(key);
    }
    copied = entries.length ? lines.join('\n') : '';
    box.scrollTop = top;
  }
  return { box, update, text: () => copied };
}

function devicePanel(actions: HTMLElement) {
  const box = node('div', null, 'device-panel'),
    list = node('div', null, 'device-list');
  const note = node('small', null, 'gpu-note'),
    jobs = processTable();
  const titles = node('div', null, 'device-head');
  titles.append(node('span', '设备'), node('span', '内存 / 显存'), node('span', '利用率'),
    node('span', '温度'), node('span', '功耗'), actions);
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
  cpu.append(cpuIdentity, cpuMemory.group, cpuUsage.group, node('span', '—'), node('span', '—'));
  cpu.hidden = true;
  list.append(cpu);
  function makeRow(index) {
    const row = node('button', null, 'gpu-row'),
      identity = node('div', null, 'gpu-identity');
    const name = node('strong'),
      temp = node('span'), watts = node('span');
    const memory = gauge('memory'),
      usage = gauge('usage');
    identity.append(name);
    row.append(identity, memory.group, usage.group, temp, watts);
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
        temp.textContent = d.temperature != null ? Math.round(d.temperature) + '°C' : '—';
        watts.textContent = d.power == null ? '—' : Math.round(d.power) + ' W';
        watts.title = power;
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
    jobs.update(visible, selected);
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
      cpuUsage.set(host.utilization == null ? '—' : Math.round(host.utilization) + '%', host.utilization);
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

function monitorPane(title, toggle, chooser = null, wake = () => {}) {
  const pane = node('section', null, 'terminal-pane'),
    bar = node('div', null, 'terminal-bar');
  const screen = node('div', null, 'terminal-screen'),
    host = node('div', null, 'terminal-host');
  const empty = node('small', 'No output yet', 'terminal-empty');
  pane.setAttribute('aria-label', title);
  screen.tabIndex = 0;
  screen.setAttribute('aria-label', title + '，只读');
  const viewport = node('div', null, 'terminal-viewport');
  viewport.append(host);
  screen.append(viewport, empty);
  if (chooser) pane.append(bar);
  pane.append(screen);
  let usedCols = 0;
  let addon: FitAddon;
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
  const devices = chooser ? null : devicePanel(bar);
  if (devices) {
    screen.classList.add('gpu-screen');
    screen.replaceChildren(devices.box);
  }
  const journal = chooser ? journalView(screen, wake, highlightLog) : null;
  const copy = action(chooser ? 'Copy output' : '复制内容', 'copy', async () => {
    const selection = window.getSelection();
    const source = devices?.box || (journal && !journal.log.hidden ? journal.log : null);
    const picked = selection?.anchorNode && source?.contains(selection.anchorNode) ? selection.toString() : '';
    const text = picked || term?.getSelection() || devices?.text() || source?.textContent || last?.plain;
    if (!text) return;
    try {
      await copyText(text);
      copy.replaceChildren(icon('check'));
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copy.replaceChildren(icon('copy')), 1400);
    } catch {
      if (source) {
        const range = document.createRange();
        range.selectNodeContents(source);
        selection.removeAllRanges();
        selection.addRange(range);
      } else term?.selectAll();
      info('请用 ⌘C 或 Ctrl+C 复制所选内容。');
    }
  });
  copy.classList.add('copy-action');
  const expand = action(chooser ? 'Expand' : '放大', 'expand', () => toggle(pane));
  if (chooser) bar.append(chooser);
  bar.append(copy, expand);
  bar.ondblclick = (e) => {
    if (!(e.target as Element).closest('button')) toggle(pane);
  };
  function zoom(target) {
    pane.hidden = !!target && target !== pane;
    const label = chooser ? (target ? 'Restore' : 'Expand') : (target ? '恢复' : '放大');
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
            black: '#585b70', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af',
            blue: '#89b4fa', magenta: '#cba6f7', cyan: '#94e2d5', white: '#cdd6f4',
            brightBlue: '#99b3ce', brightMagenta: '#cba6f7',
          }
        : {
            black: '#232426', red: '#d20f39', green: '#287b2b', yellow: '#996100',
            blue: '#1e66d5', magenta: '#8035ca', cyan: '#087e76', white: '#565962',
            brightBlack: '#656970', brightRed: '#ce3428', brightGreen: '#16803e',
            brightYellow: '#996100', brightBlue: '#4e7095', brightMagenta: '#8035ca',
            brightCyan: '#007485', brightWhite: '#333538',
          }),
    };
    fit();
  }
  function atEnd() {
    return screen.scrollHeight - screen.scrollTop - screen.clientHeight < 6;
  }
  screen.onscroll = () => {
    if (!journal.log.hidden) journal.scroll();
    else if (screen.clientHeight && !writing) followTail = atEnd();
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
  function availableWidth(style: CSSStyleDeclaration) {
    return screen.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  }
  function logColumns(width: number) {
    host.style.width = Math.floor(width) + 'px';
    // Only fit columns. The outer scroller owns the entire snapshot history.
    return Math.min(600, addon.proposeDimensions()?.cols || term.cols);
  }
  // Keep terminal cells at their natural width. Only the local viewport scrolls.
  function fit() {
    if (!journal.log.hidden) return journal.fit();
    if (!term || !screen.clientWidth || !last) return;
    const style = getComputedStyle(screen);
    const width = availableWidth(style);
    if (width > 0 && last.frame.reflow && !writing && last.cols !== logColumns(width)) {
      render(last.frame);
      return;
    }
    if (width <= 0) return;
    const grid = host.querySelector<HTMLElement>('.xterm-screen');
    if (!grid?.offsetWidth) return;
    const cell = grid.offsetWidth / term.cols;
    const natural = Math.ceil(cell * (usedCols || term.cols));
    viewport.style.width = (last.frame.reflow ? width : Math.max(width, natural)) + 'px';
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
      lineHeight: 1.35,
      minimumContrastRatio: 3,
      linkHandler: null,
      allowProposedApi: false,
    });
    addon = new FitAddon();
    term.loadAddon(addon);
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
    journal.reset();
    term?.dispose();
    term = null;
    last = null;
    writing = false;
    followTail = true;
    usedCols = 0;
    viewport.style.width = '';
    viewport.style.paddingBottom = '';
    host.style.width = '';
    host.replaceChildren();
    viewport.hidden = false;
    empty.hidden = false;
    copy.disabled = true;
    screen.scrollTop = screen.scrollLeft = 0;
  }
  function render(frame, reason?) {
    if (frame?.journal) {
      if (term) reset();
      const selection = window.getSelection();
      if (!selection?.isCollapsed && journal.log.contains(selection?.anchorNode)) return;
      viewport.hidden = true;
      empty.hidden = true;
      const more = journal.render(frame.journal);
      copy.disabled = !journal.log.textContent;
      return more;
    }
    if (!journal.log.hidden) reset();
    const hasTerminal = !!String(frame?.text || '').replace(/\x1b\[[0-9;:]*m/g, '').trim();
    if (!hasTerminal && term) reset();
    if (!hasTerminal) {
      viewport.hidden = true;
      empty.hidden = false;
      copy.disabled = true;
      empty.textContent = reason ?? 'No output yet';
      return;
    }
    viewport.hidden = false;
    if (writing || dragging || term?.hasSelection()) return;
    const capture = terminalCapture(frame);
    if (!term) open(capture);
    const width = availableWidth(getComputedStyle(screen));
    if (frame.reflow && width > 0) {
      capture.cols = logColumns(width);
      capture.rows = logRows(capture.plain, capture.cols);
    } else host.style.width = '';
    if (last?.display === capture.display && last.cols === capture.cols && last.rows === capture.rows) return;
    const follow = followTail;
    const top = screen.scrollTop,
      left = screen.scrollLeft;
    last = capture;
    empty.hidden = true;
    copy.disabled = !last.plain;
    writing = true;
    if (term.cols !== capture.cols || term.rows !== capture.rows) term.resize(capture.cols, capture.rows);
    fit();
    const active = term;
    active.write(capture.display, () => {
      if (term !== active) return;
      if (frame.reflow) {
        const rows = active.buffer.active.cursorY + 1;
        if (rows < active.rows) active.resize(active.cols, rows);
      }
      usedCols = frame.reflow ? active.cols : occupiedColumns();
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
    cursor: journal.cursor,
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
  const panes = [monitorPane('计算资源', toggle), monitorPane('终端', toggle, chooser, () => schedule())];
  const progress = terminalProgress(panes[1].pane);
  stack.append(panes[0].pane, split, panes[1].pane);
  stack.hidden = true;
  add(status, stack);
  const pane = content;
  let ratio = 50;
  function toggle(pane) {
    const full = stack.classList.toggle('zoom');
    panes.forEach((p) => p.zoom(full ? pane : null));
    split.hidden = full;
  }
  split.tabIndex = 0;
  split.setAttribute('role', 'separator');
  split.setAttribute('aria-orientation', 'horizontal');
  split.setAttribute('aria-label', '调整上下终端高度');
  split.setAttribute('aria-valuemin', '20');
  split.setAttribute('aria-valuemax', '80');
  function move(value) {
    ratio = Math.max(20, Math.min(80, Math.round(value)));
    stack.style.setProperty('--top', ratio + 'fr');
    stack.style.setProperty('--bottom', 100 - ratio + 'fr');
    split.setAttribute('aria-valuenow', String(ratio));
  }
  move(50);
  split.title = '拖动调整高度，双击恢复居中';
  split.onpointerdown = (e) => {
    if (e.button === 0) {
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
    }
  };
  split.onpointermove = (e) => {
    if (!split.hasPointerCapture(e.pointerId)) return;
    const rect = stack.getBoundingClientRect();
    move((100 * (e.clientY - rect.top - split.offsetHeight / 2)) / (rect.height - split.offsetHeight));
  };
  split.ondblclick = () => move(50);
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
      reveal();
      panes[0].render(data);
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
    progress.reset();
    panes[1].reset();
    info('');
    schedule();
  }
  function updateChoices(names, value) {
    const key = JSON.stringify([names, value]);
    if (key === known && chooser.value === value) return;
    const items = choices(names);
    for(const name of names) items[name]=state.history?.leaves?.[name]?.displayName || name;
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
        { ...scope, component: 'terminal', ...(selected ? { experiment: selected } : {}), ...panes[1].cursor() },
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
        progress.reset();
        panes[1].render(null, names.length ? 'Experiment directory changed. Select it again.' : '');
        return;
      }
      if (!data.connected) {
        progress.disconnect();
        if (!panes[1].cursor().journal) panes[1].render(null, 'Terminal disconnected. Reconnecting…');
        delay = 3000;
        return;
      }
      if (deliberate) {
        deliberate = false;
        void participation.visit('e:' + selected);
      }
      if (data.experiment !== selected || (data.selected && data.selected !== selected)) throw Error('session');
      progress.update(data);
      const frame = data.frames.find((f) => !f.gpu);
      if (data.journal && (data.journal.total || !frame) && !(data.running && frame?.reflow === false)) {
        if (panes[1].render({journal: data.journal})) delay = 50;
        return;
      }
      if (!data.selected) {
        panes[1].render(null, 'No tmux terminal yet.');
        return;
      }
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
      progress.disconnect();
      mimi.frame(false, false);
      reveal();
      delay = 3500;
      if (!panes[1].cursor().journal) panes[1].render(null, 'Terminal disconnected. Reconnecting…');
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
      progress.disconnect();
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
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      scheme.removeEventListener('change', appearance);
      progress.dispose();
      panes.forEach((p) => p.dispose());
    },
  };
}

export { mountMonitor };
