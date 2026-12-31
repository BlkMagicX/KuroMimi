// Live status stays independent of the byte window being read in the journal.
const beijing = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (seconds: number) => {
  const n = Math.max(0, Math.floor(seconds));
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(pad).join(':');
};
const duration = (n: number) => n < 60 ? Math.ceil(n) + 's' : clock(n);
const plain = (s: string) => s.replace(/\x1b\[[0-9;:]*m/g, '').trim();
const dateKey = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

// Old records have no date. Annotate midnight rollover without inventing one.
export function displayHeader(line: string) {
  return line.replace(/^── ([01]\d|2[0-3])(:[0-5]\d:[0-5]\d) UTC  /,
    (_, hour, rest) => '── ' + (Number(hour) >= 16 ? '+1d ' : '') + pad((+hour + 8) % 24) + rest + ' UTC+8  ')
    .replace(/^── 完成 · exit /, '── Done · exit ')
    .replace(/^── 失败或中断 · exit /, '── Failed or interrupted · exit ');
}

type Sample = {
  done: number; total?: number; stage?: string; unit: string; current?: string;
  seq?: number; rate?: number; eta?: number; age?: number; stamp?: string;
};
type Step = {
  id: string; label: string; elapsed?: number; exit?: number; error?: string;
  sample?: Sample; candidate?: string; age?: number;
};

function seconds(value: string) {
  return value?.split(':').reduce((s, part) => s * 60 + Number(part), 0);
}

// Require a complete tqdm bar, count pair and timing field. A percentage in
// evaluation output, such as accuracy, must never drive the progress meter.
export function tqdm(line: string): Sample | undefined {
  if (!line || line.length > 1024) return;
  const m = plain(line).match(/^(.*?)\s*(\d{1,3})%\|[^|]*\|\s*(\d+)\/(\d+)\s*\[(\d+(?::\d\d){1,2})<(?:\?|(\d+(?::\d\d){1,2})),\s*(\d+(?:\.\d+)?|\?)\s*([^,\]\s]+)[^\]]*\]$/);
  if (!m) return;
  const [, name, pct, count, size, elapsed, left, speed, units] = m;
  const done = Number(count), total = Number(size);
  if (!Number.isSafeInteger(total) || !total || done > total || Math.abs(done * 100 / total - Number(pct)) > 1) return;
  const inverted = units.startsWith('s/');
  const rate = Number(speed) > 0 ? (inverted ? 1 / Number(speed) : Number(speed)) : undefined;
  return { done, total, current: name.replace(/:\s*$/, ''), unit: units.replace(/^s\/|\/s$/g, ''),
    rate, eta: seconds(left), stamp: elapsed };
}

function element(tag: string, className: string, parent: HTMLElement) {
  const el = document.createElement(tag);
  el.className = 'km-run-' + className;
  parent.append(el);
  return el;
}

export function terminalProgress(pane: HTMLElement) {
  const bar = pane.querySelector<HTMLElement>('.terminal-bar');
  const time = element('time', 'time', bar);
  bar.querySelector('.copy-action').before(time);
  const box = element('div', 'summary', pane);
  bar.after(box);
  const row = element('div', 'row', box);
  const status = element('strong', 'status', row);
  const title = element('strong', 'title', row);
  const current = element('span', 'current', row);
  const left = element('strong', 'remaining', row);
  const eta = element('span', 'eta', row);
  const detail = element('div', 'detail', box);
  const pct = element('strong', 'percent', detail);
  const count = element('span', 'count', detail);
  const track = element('div', 'track', detail);
  const fill = element('div', 'fill', track);
  const speed = element('span', 'rate', detail);
  const elapsed = element('span', 'elapsed', detail);
  box.hidden = true;
  box.setAttribute('aria-label', 'Current experiment step');
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', 'Step progress');
  let last: Sample, changed = 0, sampled = 0, average = 0, intervals = 0;
  let key = '', tail = '', journalId = '', previousEnd = 0, lastPoll = 0;
  let view: Step, running = false, offline = false;

  function reset() {
    key = tail = journalId = '';
    previousEnd = 0;
    view = last = undefined;
    box.hidden = true;
    running = offline = false;
  }

  function observe(step: Step, now: number) {
    const sample = step.sample || tqdm(step.candidate);
    if (step.id === key && sample?.seq != null && last?.seq != null && sample.seq <= last.seq) return;
    if (key !== step.id || (sample && last && (sample.stage !== last.stage ||
        sample.unit !== last.unit || sample.total !== last.total ||
        (sample.seq == null && sample.current !== last.current) || sample.done < last.done))) {
      last = undefined;
      average = intervals = 0;
      key = step.id;
    }
    if (!sample || !Number.isSafeInteger(sample.done) || sample.done < 0 ||
        sample.total != null && (!Number.isSafeInteger(sample.total) || sample.total < sample.done || sample.total <= 0)) return;
    if (last && sample.seq == null && sample.done === last.done && sample.stamp === last.stamp) return;
    const at = now - (sample.age ?? step.age ?? 0);
    if (last && at - sampled >= 30) intervals = 0;
    if (last && at > sampled && at - sampled < 30 && sample.done > last.done) {
      const rate = (sample.done - last.done) / (at - sampled);
      if (average && (rate > 3 * average || rate < average / 3)) intervals = 0;
      average = intervals ? average * .65 + rate * .35 : rate;
      intervals++;
    }
    if (!last || sample.done !== last.done) sampled = at;
    changed = at;
    last = sample;
  }

  function draw() {
    const wall = Date.now();
    time.textContent = 'Beijing time (UTC+8)  ' + beijing.format(wall);
    time.title = dateKey(wall) + ' · Asia/Shanghai';
    if (!view) return;
    const now = performance.now() / 1000;
    const { label, exit, error } = view;
    const ended = exit != null;
    const lost = !ended && (offline || now - lastPoll > 10);
    const active = running && !ended && !lost;
    const age = Math.max(0, now - changed);
    const stale = active && last && age >= 30;
    const total = last?.total;
    const stage = active && !!last?.stamp;
    const atTotal = active && total && last.done === total;
    box.hidden = false;
    box.dataset.state = ended ? exit ? 'failed' : 'done' : lost || stale || !active ? 'waiting' : 'running';
    status.textContent = ended ? exit ? 'Step failed' : 'Step complete' :
      lost ? 'Reconnecting' : !active ? 'Stopped' : atTotal && !stage ? 'Finalizing' : 'Running';
    title.textContent = title.title = label || 'Experiment';
    current.textContent = current.title = ended ? error || '' :
      [last?.stage === label ? '' : last?.stage, last?.current].filter(Boolean).join(' · ');
    eta.textContent = '';
    left.textContent = '';
    detail.hidden = ended || !active && !last;
    elapsed.textContent = view.elapsed != null ? 'Elapsed ' + clock(view.elapsed + (active ? now - lastPoll : 0)) :
      last?.stamp ? 'Stage ' + clock(seconds(last.stamp) + (active ? age : 0)) : '';
    if (ended) {
      left.textContent = 'exit ' + exit;
      eta.textContent = view.elapsed == null ? '' : view.elapsed < .1 ? '< 0.1s' : view.elapsed.toFixed(1) + 's';
      return;
    }
    pct.textContent = total ? +(100 * last.done / total).toFixed(1) + '%' : '';
    count.textContent = last ? last.done + (total ? ' / ' + total : '') + ' ' + (last.unit || 'items') : '';
    track.hidden = !total;
    if (total) {
      fill.style.width = last.done * 100 / total + '%';
      track.setAttribute('aria-valuenow', String(last.done));
      track.setAttribute('aria-valuemax', String(total));
    }
    const rate = last?.rate || (intervals >= 3 ? average : 0);
    speed.textContent = active && !stale && rate ? +rate.toPrecision(3) + ' ' + (last.unit || 'items') + '/s' : '';
    if (!active) left.textContent = lost ? 'Updates paused' : 'Exit status unknown';
    else if (stale) left.textContent = 'No update for ' + duration(age);
    else if (!total) left.textContent = 'ETA unavailable';
    else if (atTotal && stage) left.textContent = 'Stage complete';
    else if (!atTotal) {
      const estimate = last.eta ?? (rate && (total - last.done) / rate);
      const remaining = Math.ceil(estimate - age);
      if (remaining > 0 && remaining < 315360000) {
        const finish = wall + remaining * 1000;
        left.textContent = '~' + duration(remaining) + (stage ? ' left in stage' : ' left in step');
        eta.textContent = 'ETA ' + (dateKey(wall) === dateKey(finish) ? '' : dateKey(finish) + ' ') + beijing.format(finish);
      } else left.textContent = 'Estimating…';
    }
  }

  function update(data) {
    const journal = data.journal;
    const frame = data.frames?.find(f => !f.gpu);
    if (journal && journal.id !== journalId) {
      reset();
      journalId = journal.id;
    }
    running = !!data.running;
    offline = false;
    lastPoll = performance.now() / 1000;
    let step: Step = journal?.step;
    if (!step && running) {
      // Older workers and manual panes have no separate status file.
      if (journal && journal.end === journal.total && journal.end !== previousEnd) {
        tail = ((previousEnd === journal.start ? tail : '') + journal.text).slice(-8192);
        previousEnd = journal.end;
      } else if (!journal) tail = (frame?.text || '').slice(-8192);
      const lines = tail.split(/[\r\n]/).reverse();
      const boundary = lines.findIndex(l => l.startsWith('── '));
      const header = boundary < 0 ? '' : lines[boundary];
      const candidate = lines.slice(0, boundary < 0 ? lines.length : boundary).find(l => tqdm(l));
      const label = header.match(/^── .*? UTC(?:\+8)?  (.+) ──$/)?.[1];
      step = { id: 'legacy:' + (journalId || data.pane) + header, label: label || 'Experiment', candidate };
    }
    if (!step) return reset();
    view = step;
    observe(view, lastPoll);
    draw();
  }
  draw();
  const ticker = window.setInterval(draw, 1000);
  return { update, reset, disconnect() { offline = true; draw(); }, dispose() { clearInterval(ticker); } };
}
