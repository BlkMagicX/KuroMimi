// The remote file is byte-addressed. Never derive its cursor from decoded,
// sanitized text (UTF-8, escapes and progress redraws all change its length).
type Chunk = { id: string; start: number; end: number; total: number; text: string; reset: boolean };
const pageSize = 64 * 1024;
const colors = [
  '#585b70', 'light-dark(#d20f39,#f38ba8)', 'light-dark(#287b2b,#a6e3a1)',
  'light-dark(#996100,#f9e2af)', 'light-dark(#1e66d5,#89b4fa)',
  'light-dark(#8839ef,#cba6f7)', 'light-dark(#087e76,#94e2d5)', 'var(--ink)',
];

// Render text nodes only. Keep snapshot-style emphasis and basic SGR colors,
// but never replay escape sequences or let remote output manufacture markup.
function paint(log: HTMLElement, text: string) {
  const fragment = document.createDocumentFragment();
  let bold = false, color = '', index = 0;
  function append(end: number) {
    if (end <= index) return;
    const part = text.slice(index, end);
    if (!bold && !color) fragment.append(part);
    else {
      const span = document.createElement('span');
      span.style.color = color;
      if (bold) span.style.fontWeight = '600';
      span.textContent = part;
      fragment.append(span);
    }
  }
  for (const m of text.matchAll(/\x1b\[([\d;:]{0,96})m/g)) {
    append(m.index);
    index = m.index + m[0].length;
    const codes = m[1].split(/[;:]/).map(Number);
    for (let i = 0; i < codes.length; i++) {
      const n = codes[i];
      if (!n || n === 22) bold = false;
      if (!n || n === 39) color = '';
      if (n === 1) bold = true;
      if (n >= 30 && n <= 37 || n >= 90 && n <= 97) color = colors[n % 10];
      if (n === 38 || n === 48 || n === 58) i += codes[i + 1] === 2 ? 4 : 2;
    }
  }
  append(text.length);
  log.replaceChildren(fragment);
}

export function journalView(screen: HTMLElement, wake: () => void, highlight: (lines: string[]) => string) {
  const log = document.createElement('div');
  log.className = 'terminal-journal';
  log.hidden = true;
  screen.append(log);
  const pages: Chunk[] = [];
  let older = false, following = true, total = 0;
  const first = () => pages[0];
  const last = () => pages[pages.length - 1];
  function reset() {
    pages.length = 0;
    older = false;
    following = true;
    total = 0;
    log.hidden = true;
    log.replaceChildren();
  }
  function atEnd() {
    return screen.scrollHeight - screen.scrollTop - screen.clientHeight < 6;
  }
  screen.addEventListener('keydown', e => {
    if (!log.hidden && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      window.getSelection()?.selectAllChildren(log);
    }
  });
  function previous() {
    if (!older && first()?.start > 0) {
      older = true;
      wake();
    }
  }
  function scroll() {
    if (!pages.length || !screen.clientHeight) return;
    following = atEnd() && last().end === total;
    if (screen.scrollTop < 36 && !atEnd()) previous();
    if (atEnd() && last().end < total) wake();
  }
  screen.addEventListener('wheel', e => {
    if (e.deltaY < 0 && screen.scrollTop < 36) previous();
  }, { passive: true });
  function cursor() {
    if (!pages.length) return {};
    const journal = first().id;
    if (older) return { journal, before: first().start };
    // While browsing a full window, query the tail for status only. Resume
    // from the retained offset when the reader scrolls down, never from total.
    const offset = !following && !atEnd() && pages.length >= 4 ? total : last().end;
    return { journal, offset };
  }
  function draw() {
    const raw = pages.map(p => p.text).join('')
      .replace(/\x1b\[[0-9;:]{0,96}m|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, s => s.length > 1 ? s : '');
    const lines = raw.replace(/\r\n/g, '\n').split('\n').map(line => {
      // Keep the last tqdm redraw; a trailing CR may be half of CRLF.
      let end = line.length;
      while (end && line[end - 1] === '\r') end--;
      return line.slice(line.lastIndexOf('\r', end - 1) + 1, end);
    });
    paint(log, highlight(lines));
  }
  function render(chunk: Chunk) {
    if (chunk.reset || chunk.id !== first()?.id) reset();
    log.hidden = false;
    const top = screen.scrollTop;
    total = chunk.total;
    if (!pages.length) {
      pages.push(chunk);
      draw();
    } else if (chunk.end === first().start && chunk.start < chunk.end) {
      older = false;
      if (pages.length >= 4) {
        pages.pop();
        draw();
      }
      const height = log.offsetHeight;
      pages.unshift(chunk);
      draw();
      screen.scrollTop = top + log.offsetHeight - height;
      following = atEnd() && last().end === total;
    } else if (chunk.start === last().end && chunk.end > chunk.start) {
      const tail = last();
      let removed = 0;
      if (chunk.end - tail.start <= pageSize) {
        tail.end = chunk.end;
        tail.text += chunk.text;
      } else {
        if (pages.length >= 4) {
          if (!following && !atEnd()) return false;
          const height = log.offsetHeight;
          pages.shift();
          draw();
          removed = height - log.offsetHeight;
        }
        pages.push(chunk);
      }
      draw();
      if (!following) screen.scrollTop = Math.max(0, top - removed);
    }
    if (following) screen.scrollTop = screen.scrollHeight;
    if (screen.clientHeight && log.offsetHeight < screen.clientHeight && pages.length < 4 && first().start)
      older = true;
    // A partial UTF-8 character can leave end < total without readable
    // bytes. Do not spin until the producer finishes that character.
    return older || (chunk.end > chunk.start && atEnd() && last().end < total);
  }
  function fit() {
    if (following && !log.hidden) screen.scrollTop = screen.scrollHeight;
  }
  return { log, cursor, reset, render, scroll, fit };
}
