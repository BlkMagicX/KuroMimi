import { Unzip, UnzipInflate } from 'fflate';

// Decode only word/document.xml. No relationships, embedded objects or network
// access. Yield after a page of text or a bounded amount of XML work.
export function* wordPages(bytes: Uint8Array): Generator<string, void> {
  let found = false, complete = false, inText = false;
  let pending = '', text = '', work = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function consume(data: Uint8Array, last: boolean) {
    work += data.length;
    pending += decoder.decode(data, { stream: !last });
    const token = /<([^>]*)>/g;
    let start = 0;
    for (let match; (match = token.exec(pending)); ) {
      if (inText) text += decode(pending.slice(start, match.index));
      start = token.lastIndex;
      const tag = match[1].trim().split(/\s/, 1)[0];
      if (/^(?:[\w.-]+:)?t$/.test(tag)) inText = !match[1].endsWith('/');
      else if (/^\/(?:[\w.-]+:)?t$/.test(tag)) inText = false;
      else if (/^\/(?:[\w.-]+:)?p$/.test(tag) || /^(?:[\w.-]+:)?br\/?$/.test(tag)) text += '\n';
      else if (/^(?:[\w.-]+:)?tab\/?$/.test(tag)) text += '\t';
    }
    pending = pending.slice(start);
    if (inText && pending.length > 8192 && !pending.includes('<')) {
      const end = pending.length - 16;
      const split = pending.lastIndexOf('&', end);
      const limit = split >= end - 16 ? split : end;
      text += decode(pending.slice(0, limit));
      pending = pending.slice(limit);
    }
    if (pending.length > (1 << 20)) throw Error('Word 正文包含异常标记。');
    complete = last;
  }
  const archive = new Unzip(file => {
    if (file.name !== 'word/document.xml' || found) return;
    found = true;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      consume(data, final);
    };
    file.start();
  });
  archive.register(UnzipInflate);
  for (let i = 0; i < bytes.length && !complete; i += 4096) {
    archive.push(bytes.subarray(i, i+4096), i+4096 >= bytes.length);
    if (!complete && (text.length >= 80000 || work >= (8 << 20))) {
      yield text;
      text = '';
      work = 0;
    }
  }
  if (!complete) throw Error('无法读取 Word 正文。');
  if (text) yield text;
}
function decode(value: string) {
  const xml = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (all, code) =>
    xml[code] ?? String.fromCodePoint(code.startsWith('#x') ? parseInt(code.slice(2),16) : Number(code.slice(1))));
}
