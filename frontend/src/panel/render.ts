import { markdownMath, reportMath, texArticle, typeset } from './math';
// One offline rendering surface for Sync, Explore, drafts and evidence exports.
import DOMPurify from 'dompurify';
import { csvParseRows, tsvParseRows } from 'd3-dsv';
import { unzipSync } from 'fflate';
import { decode as decodeTiff } from 'tiff';
import { from64, icon, input, node, renderer } from './panel';

export const extOf = (path: string) => path.split('.').pop().toLowerCase();
export const imageTypes = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', svg: 'svg+xml', tif: 'tiff', tiff: 'tiff' };
export interface RenderTarget {
  body: HTMLElement;
  locator?: string;
  nativeScope?: Record<string,unknown>;
  controls?: HTMLElement[];
  detach?: () => boolean;
  tools?: HTMLElement;
  current?: () => boolean;
  dispose?: () => void;
}
export function toolButton(label, key, run) {
  const b = node('button', null, 'tool-icon');
  b.type = 'button';
  b.append(icon(key));
  b.title = label;
  b.setAttribute('aria-label', label);
  b.onclick = run;
  return b;
}

function openPdf(bytes: Uint8Array) {
  return globalThis.pdfjsLib.getDocument({
    data: bytes, isEvalSupported: false, enableXfa: false, useSystemFonts: true,
    useWasm: false, isOffscreenCanvasSupported: false,
  });
}
function raster(page, scale: number) {
  const viewport = page.getViewport({ scale });
  const canvas = node('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  return { canvas, job: page.render({ canvas, viewport }) };
}
export async function pdfPages(data: string) {
  await renderer('pdf');
  const task = openPdf(from64(data));
  const pages: string[] = [];
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 8) throw Error('一次最多引用 8 页，请改选较短的文档。');
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const unit = page.getViewport({ scale: 1 });
      const { canvas, job } = raster(page, 1500 / Math.max(unit.width, unit.height));
      await job.promise;
      pages.push(canvas.toDataURL('image/png').split(',')[1]);
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

function visualPreview(bytes, ext, body, tools, locator = "") {
  let scale = 1,
    page = 1,
    pdf,
    task,
    render,
    disposed = false,
    serial = 0,
    text = false,
    fileReader;
  const stage = node('div', null, 'preview-visual'),
    label = node('small'),
    zoom = node('button', '适宽');
  zoom.type = 'button';
  const step = (label, glyph, delta) =>
    toolButton(label, glyph, () => {
      scale = Math.min(5, Math.max(0.5, scale + delta));
      paint();
    });
  zoom.onclick = () => {
    scale = 1;
    paint();
  };
  const prev = toolButton('上一页', 'back', () => {
      page--;
      paint();
    }),
    next = toolButton('下一页', 'right', () => {
      page++;
      paint();
    });
  if(locator && ext!=='pdf'){
    const rect=/^region:(\d+),(\d+),(\d+),(\d+)$/.exec(locator)?.slice(1).map(Number);
    if(rect && rect[2] && rect[3] && rect[0]+rect[2]<=100 && rect[1]+rect[3]<=100){
      const frame=node('div');
      frame.style.cssText='position:relative;display:inline-block;line-height:0;flex:none;width:100%';
      const mark=node('div');
      mark.style.cssText='position:absolute;pointer-events:none;border:2px solid #ff85b4;left:'+rect[0]+'%;top:'+rect[1]+'%;width:'+rect[2]+'%;height:'+rect[3]+'%';
      frame.append(mark);stage.append(frame);
      stage.dataset.region='1';
    }else tools.prepend(node('small','区域失效 · 已打开全图'));
  }
  if (ext === 'pdf') {
    prev.disabled = next.disabled = true;
    tools.append(
      prev,
      label,
      next,
      toolButton('切换文字视图', 'file', () => {
        text = !text;
        paint();
      }),
    );
  }
  tools.append(step('缩小', 'minus', -0.25), zoom, step('放大', 'plus', 0.25));
  body.append(stage);
  const fail = (e) => {
    if (!disposed && e.name !== 'RenderingCancelledException')
      stage.replaceChildren(node('p', '无法预览此文件，请使用本地应用打开。', 'error'));
  };
  let image;
  async function paint() {
    if (disposed) return;
    zoom.textContent = scale === 1 ? '适宽' : Math.round(scale * 100) + '%';
    if (image) {
      if(stage.dataset.region){
        const frame=stage.firstElementChild as HTMLElement;
        if(image.parentNode!==frame)frame.prepend(image);
        image.style.width='100%';frame.style.width=scale*100+'%';
      }else image.style.width = scale * 100 + '%';
      return;
    }
    if (!pdf) return;
    const id = ++serial;
    render?.cancel();
    prev.disabled = page === 1;
    next.disabled = page >= pdf.numPages;
    label.textContent = page + ' / ' + pdf.numPages;
    try {
      const sheet = await pdf.getPage(page);
      if (disposed || id !== serial) return;
      if (text) {
        const layer = await sheet.getTextContent();
        if (!disposed && id === serial)
          stage.replaceChildren(
            node(
              'pre',
              layer.items.map((t) => t.str + (t.hasEOL ? '\n' : ' ')).join('') || '此页没有可提取的文字。',
            ),
          );
        return;
      }
      const base = sheet.getViewport({ scale: 1 }),
        w = Math.max(80, stage.clientWidth) * scale;
      const px = Math.min(
        (w * Math.min(stage.ownerDocument.defaultView.devicePixelRatio || 1, 2)) / base.width,
        Math.sqrt(12000000 / (base.width * base.height)),
        8000 / Math.max(base.width, base.height),
      );
      const { canvas, job } = raster(sheet, px);
      canvas.style.width = w + 'px';
      render = job;
      await render.promise;
      if (!disposed && id === serial) {
        stage.replaceChildren(canvas);
        sheet.cleanup();
      }
    } catch (e) {
      if (id === serial) fail(e);
    }
  }
  let lastWidth = 0, frame = 0;
  const owner = body.ownerDocument.defaultView;
  const observer = new owner.ResizeObserver(() => {
    if (!stage.clientWidth || stage.clientWidth === lastWidth) return;
    lastWidth = stage.clientWidth;
    owner.cancelAnimationFrame(frame);
    frame = owner.requestAnimationFrame(paint);
  });
  if (ext === 'pdf') {
    try {
      task = openPdf(bytes.slice()); // PDF.js may take ownership of the buffer.
      task.promise
        .then((doc) => {
          if (!disposed) {
            pdf = doc;
            const requested=Number(/^p(?:age:)?([1-9]\d*)$/i.exec(locator)?.[1]);
            if(requested && requested<=pdf.numPages)page=requested;
            else if(locator)tools.prepend(node('small','页码失效 · 已打开全文'));
            observer.observe(stage);
          }
        })
        .catch(fail);
    } catch (e) {
      fail(e);
    }
  } else {
    if (ext === 'tif' || ext === 'tiff') {
      image = tiffCanvas(bytes);
      stage.append(image);
      paint();
      return;
    }
    // Embedded hosts may disallow blob: image URLs. Decode PNG bytes directly.
    const blob = new Blob([bytes], { type: 'image/' + imageTypes[ext] });
    function loadImage() {
      if (disposed) return;
      fileReader = new FileReader();
      fileReader.onerror = fail;
      fileReader.onload = () => {
        if (disposed) return;
        image = node('img');
        image.alt = '图片预览';
        image.onerror = fail;
        image.src = fileReader.result;
        stage.append(image);
        paint();
      };
      fileReader.readAsDataURL(blob);
    }
    if (ext === 'png' && typeof createImageBitmap === 'function') {
      createImageBitmap(blob)
        .then((bitmap) => {
          try {
            if (disposed) return;
            const canvas = node('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', '图片预览');
            const renderer = canvas.getContext('bitmaprenderer');
            if (renderer) renderer.transferFromImageBitmap(bitmap);
            else canvas.getContext('2d').drawImage(bitmap, 0, 0);
            image = canvas;
            stage.append(canvas);
            paint();
          } finally {
            bitmap.close();
          }
        })
        .catch(loadImage);
    } else loadImage();
  }
  return () => {
    disposed = true;
    owner.cancelAnimationFrame(frame);
    observer.disconnect();
    render?.cancel();
    task?.destroy().catch(() => {});
    fileReader?.abort();
  };
}
function tablePreview(rows, body, tools) {
  const header = rows.shift() || [],
    size = Math.max(1, Math.min(100, Math.floor(10000 / Math.max(1, header.length))));
  let filtered = rows,
    page = 0,
    column = -1,
    direction = 1;
  const table = node('table'),
    head = table.createTHead().insertRow(),
    tbody = table.createTBody();
  const search = input('搜索表格'),
    label = node('small'),
    prev = toolButton('上一页', 'back', () => {
      page--;
      draw();
    }),
    next = toolButton('下一页', 'right', () => {
      page++;
      draw();
    });
  function draw() {
    const start = page * size;
    label.textContent = filtered.length
      ? start + 1 + '–' + Math.min(filtered.length, start + size) + ' / ' + filtered.length
      : '0';
    prev.disabled = !page;
    next.disabled = start + size >= filtered.length;
    const fragment = document.createDocumentFragment();
    for (const data of filtered.slice(start, start + size)) {
      const row = node('tr');
      fragment.append(row);
      for (const cell of data) row.insertCell().textContent = cell;
    }
    tbody.replaceChildren(fragment);
    body.scrollTop = 0;
  }
  function update() {
    const q = search.value.toLocaleLowerCase();
    filtered = q ? rows.filter((r) => r.some((c) => c.toLocaleLowerCase().includes(q))) : rows.slice();
    if (column !== -1) {
      const collator = new Intl.Collator(undefined, { numeric: true });
      filtered.sort((a, b) => {
        const x = a[column] ?? '',
          y = b[column] ?? '';
        return (
          direction * (x && y && Number.isFinite(+x) && Number.isFinite(+y) ? +x - +y : collator.compare(x, y))
        );
      });
    }
    page = 0;
    draw();
  }
  header.forEach((h, i) => {
    const th = node('th'),
      b = node('button', h || '#' + (i + 1));
    b.type = 'button';
    b.title = '点击排序';
    b.onclick = () => {
      direction = column === i ? -direction : 1;
      column = i;
      for (const cell of head.cells) cell.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      update();
    };
    th.append(b);
    head.append(th);
  });
  search.type = 'search';
  search.oninput = update;
  tools.append(search, prev, label, next);
  body.append(table);
  draw();
}
export async function renderKnowledge(target:HTMLElement,text:string){
  if(/[\\$]/.test(text))await renderer('math').catch(()=>{});
  try{target.replaceChildren(markdown(text));}catch{target.textContent=text;}
}
function markdown(text: string) {
  return markdownMath(text, articleFrom);
}
function report(text: string) {
  return reportMath(articleFrom(text));
}
// Reports start as static content. Neither raw HTML nor notebook output may
// install scripts, styles, forms or network references in the host panel.
const clean = DOMPurify(window);
clean.addHook('uponSanitizeAttribute', (_, attr) => {
  if (attr.attrName === 'src' && !/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(attr.attrValue))
    attr.keepAttr = false;
});
function articleFrom(html: string) {
  const article = node('article');
  article.append(clean.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ('article section div span p h1 h2 h3 h4 h5 h6 b i strong em u s del ins sup sub small mark ' +
      'br hr pre code blockquote kbd samp ol ul li dl dt dd table caption thead tbody tfoot tr th td ' +
      'figure figcaption img details summary a').split(' '),
    ALLOWED_ATTR: ['alt', 'title', 'colspan', 'rowspan', 'start', 'src'],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  }));
  for (const table of article.querySelectorAll('table')) {
    const wrap = node('div', null, 'md-table');
    table.replaceWith(wrap);
    wrap.append(table);
  }
  for (const img of article.querySelectorAll<HTMLImageElement>('img:not([src])')) img.replaceWith(img.alt || '');
  for (const link of article.querySelectorAll('a')) link.className = 'md-link';
  return article;
}

function tiffCanvas(bytes: Uint8Array) {
  const pages = [0];
  const [meta] = decodeTiff(bytes, { pages, ignoreImageData: true });
  const { width, height, samplesPerPixel: channels, bitsPerSample } = meta;
  if (!width || !height || width * height > 16000000 || ![1, 2, 3, 4].includes(channels) ||
      ![0, 1, 2].includes(meta.type) || ![8, 16].includes(bitsPerSample))
    throw Error('暂不支持此 TIFF 的尺寸或像素格式。');
  const [{ data }] = decodeTiff(bytes, { pages });
  const canvas = node('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'TIFF 首页');
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(width, height);
  const shift = bitsPerSample - 8, gray = channels < 3, invert = meta.type === 0;
  for (let p = 0, i = 0; p < width * height; p++, i += channels) {
    const r = (data[i] >> shift) ^ (invert ? 255 : 0);
    pixels.data[4 * p] = r;
    pixels.data[4 * p + 1] = gray ? r : data[i + 1] >> shift;
    pixels.data[4 * p + 2] = gray ? r : data[i + 2] >> shift;
    pixels.data[4 * p + 3] = channels % 2 ? 255 : data[i + channels - 1] >> shift;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

// Extract the main Word story only. No embedded objects or external relationships.
function wordText(bytes: Uint8Array) {
  const name = 'word/document.xml';
  const xml = unzipSync(bytes, { filter: f => f.name === name && f.originalSize <= 8 << 20 })[name];
  if (!xml) throw Error('无法读取 Word 正文，或正文超过 8 MiB。');
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
  const paragraphs = Array.from(doc.getElementsByTagNameNS('*', 'p'));
  if (!paragraphs.length) throw Error('未找到可显示的 Word 正文。');
  return paragraphs.map(p => Array.from(p.getElementsByTagNameNS('*', 't'), t => t.textContent).join('')).join('\n');
}

function notebook(text: string) {
  const { cells } = JSON.parse(text);
  const view = node('article');
  const lines = (v) => Array.isArray(v) ? v.join('') : String(v ?? '');
  for (const cell of cells) {
    const code = lines(cell.source);
    const group = node('section', null, 'notebook-cell');
    view.append(group);
    group.append(cell.cell_type === 'markdown' ? markdown(code) : node('pre', code));
    for (const output of cell.outputs || []) {
      const data = output.data || {};
      if (data['image/png'] || data['image/jpeg']) {
        const mime = data['image/png'] ? 'image/png' : 'image/jpeg';
        const img = node('img');
        img.src = 'data:' + mime + ';base64,' + lines(data[mime]);
        img.alt = '单元格输出';
        group.append(img);
      } else if (data['text/latex']) {
        const tex = lines(data['text/latex']).trim();
        group.append(typeset(tex, !/^(?:\$|\\[[(])/.test(tex)));
      } else if (data['text/html']) group.append(report(lines(data['text/html'])));
      else if (data['text/markdown']) group.append(markdown(lines(data['text/markdown'])));
      else {
        const plain = lines(output.text ?? data['text/plain'] ?? output.evalue);
        if (plain) group.append(node('pre', plain));
      }
    }
  }
  return view;
}

function records(text: string) {
  const items = text.split(/\r?\n/).filter(s => s.trim()).map(s => {
    const value = JSON.parse(s);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  });
  const keys = [...new Set<string>(items.flatMap(o => Object.keys(o)))];
  if (!keys.length || keys.length > 150 || keys.length * items.length > 1000000) return;
  return [keys, ...items.map(o => keys.map(k =>
    !Object.hasOwn(o, k) ? '' : typeof o[k] === 'string' ? o[k] : JSON.stringify(o[k])))];
}

function patch(text: string) {
  const pre = node('pre', null, 'patch');
  for (const line of text.split('\n')) {
    const kind = line.startsWith('@@') ? 'hunk' : line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : '';
    pre.append(node('span', line + '\n', kind));
  }
  return pre;
}

function table(rows: string[][], body: HTMLElement, tools: HTMLElement) {
  if (!rows?.length || rows[0].length > 1000) throw Error();
  tablePreview(rows, body, tools);
}
// Only a deliberate action runs a self-contained report. No same-origin
// privilege, host bridge, popups, downloads, or external subresources.
function interactiveReport(source: string, body: HTMLElement, tools: HTMLElement, reset: () => void) {
  const run = node('button', '运行交互');
  run.title = '仅运行可信文件中的内嵌脚本，不加载外部依赖';
  run.type = 'button';
  run.onclick = () => {
    const frame = node('iframe', null, 'report-frame');
    frame.title = '交互式 HTML 预览';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
      "img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
    frame.srcdoc = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
      policy + '"><meta name="referrer" content="no-referrer">' + source;
    const stop = node('button', '返回静态预览');
    stop.type = 'button';
    stop.onclick = reset;
    tools.replaceChildren(stop, node('small', '仅限内嵌资源'));
    body.replaceChildren(frame);
  };
  tools.append(run);
}
function html(text: string) {
  const result = report(text);
  return result.textContent.trim() || result.querySelector('img')
    ? result : node('p', '没有可显示的静态内容，可切换原文查看。');
}

type Formatter = (text: string, body: HTMLElement, tools: HTMLElement) => HTMLElement | void;
interface Format {
  icon: string;
  math?: boolean;
  visual?: boolean;
  format?: Formatter;
}
// One registry for format selection, file glyphs and optional components.
const formats = new Map<string, Format>();
function register(names: string, icon: string, options: Omit<Format, 'icon'> = {}) {
  for (const name of names.split(' ')) formats.set(name, { icon, ...options });
}
register('pdf', 'pdf', { visual: true });
register(Object.keys(imageTypes).join(' '), 'photo', { visual: true });
register('eps', 'photo');
register('md markdown', 'document', { math: true, format: markdown });
register('tex latex', 'document', { math: true, format: texArticle });
register('html htm', 'code', { math: true, format: html });
register('ipynb', 'code', { math: true, format: notebook });
register('json', 'code', { format: s => node('pre', JSON.stringify(JSON.parse(s), null, 2)) });
register('jsonl', 'code', { format: (s, b, t) => table(records(s), b, t) });
register('csv', 'spreadsheet', { format: (s, b, t) => table(csvParseRows(s), b, t) });
register('tsv', 'spreadsheet', { format: (s, b, t) => table(tsvParseRows(s), b, t) });
register('diff patch', 'code', { format: patch });
register('txt docx rst', 'document');
register('py js yaml yml', 'code');
register('xls xlsx', 'spreadsheet');
export const formatOf = (path: string): Format => formats.get(extOf(path)) || { icon: 'file' };

// EPS can wrap a TIFF preview. Never interpret PostScript instructions.
function epsImage(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 30 || view.getUint32(0) !== 0xc5d0d3c6) return;
  const offset = view.getUint32(20, true), length = view.getUint32(24, true);
  if (length && offset >= 30 && offset + length <= bytes.length) return bytes.slice(offset, offset + length);
}

// All targets share one locator interpretation. Invalid selectors fall back to the whole document.
function excerpt(text:string, ext:string, locator:string):string {
  const lines = text.split(/\r?\n/);
  const match = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/i.exec(locator);
  if(match){
    const a=+match[1], b=+(match[2]||a);
    if(a<=b && b<=lines.length) return lines.slice(a-1,b).join('\n');
    throw Error();
  }
  const rows=/^rows:(\d+)(?:-(\d+))?(?:\s+cols:(.+))?$/.exec(locator);
  if(rows && (ext==='csv'||ext==='tsv')){
    const data=(ext==='csv'?csvParseRows:tsvParseRows)(text);
    const a=+rows[1],b=+(rows[2]||a);
    if(!a || b<a || b>=data.length)throw Error();
    const cols=rows[3]?.split(',').map(s=>s.trim())||data[0];
    const indexes=cols.map(name=>data[0].indexOf(name));
    if(indexes.some(i=>i<0 || data[0].lastIndexOf(data[0][i])!==i))throw Error();
    return [data[0],...data.slice(a,b+1)].map(row=>indexes.map(i=>{
      if(row[i]===undefined)throw Error();
      return '"'+row[i].replaceAll('"','""')+'"';
    }).join(ext==='csv'?',':'\t')).join('\n');
  }
  if(ext==='json'||ext==='jsonl'){
    const spec=ext==='jsonl'?/^L(\d+)(\/.*)$/.exec(locator):null;
    let obj=JSON.parse(spec?lines[+spec[1]-1]:text);
    const pointer=spec?.[2]||locator;
    if(!pointer.startsWith('/'))throw Error();
    for(const part of pointer.slice(1).split('/')){
      const key=part.replaceAll('~1','/').replaceAll('~0','~');
      if(!obj || typeof obj!=='object'||!Object.hasOwn(obj,key))throw Error();
      obj=obj[key];
    }
    return JSON.stringify(obj,null,2);
  }
  if(locator.startsWith('#') && ['htm','html'].includes(ext)){
    const result=clean.sanitize(text,{RETURN_DOM_FRAGMENT:true});
    const found=Array.from(result.querySelectorAll('[id]')).filter((e:Element)=>e.id===locator.slice(1));
    if(found.length===1)return (found[0] as Element).outerHTML;
  }else if(locator.startsWith('#')){
    const titles=lines.map((line,i)=>({i,m:/^(#{1,6})\s+(.+?)\s*$/.exec(line)}));
    const found=titles.filter(t=>t.m?.[2]===locator.slice(1).trim());
    if(found.length===1){
      const start=found[0];
      const stop=titles.find(t=>t.i>start.i&&t.m&&t.m[1].length<=start.m[1].length);
      return lines.slice(start.i,stop?.i).join('\n');
    }
  }else if(locator.startsWith('eq:')){
    const label='\\label{'+locator.slice(3)+'}';
    const found=text.split(/\n\s*\n/).filter(block=>block.includes(label));
    if(found.length===1)return found[0];
  }
  throw Error();
}

export type PreviewData = string | Uint8Array;
export async function renderContent(target: RenderTarget, path: string, data: PreviewData) {
  const { body, tools, current } = target;
  let ext = extOf(path);
  if (ext === 'eps' && typeof data !== 'string') {
    const tiff = epsImage(data);
    if (tiff) { data = tiff; ext = 'tiff'; }
  }
  const { visual, math, format } = formatOf(ext);
  if (ext === 'pdf') await renderer('pdf');
  if (current && !current()) return;
  if (visual) {
    body.replaceChildren();
    target.dispose = visualPreview(data, ext, body, tools, target.locator);
    return;
  }
  let text = typeof data === 'string' ? data : ext === 'docx' ? wordText(data)
    : new TextDecoder('utf-8', { fatal: true }).decode(data);
  if (text.includes('\0')) throw Error('此文件暂不支持在线预览。');
  if (math && (ext === 'tex' || ext === 'latex' || /[\\$]/.test(text)))
    await renderer('math').catch(() => {}); // Keep readable TeX when unavailable.
  if (current && !current()) return;
  const full=text;
  const location=node('button');
  let located=false,unavailable=false;
  if(target.locator){
    try {text=excerpt(full,ext,target.locator);located=true;}
    catch {unavailable=true;}
  }
  const fragment=text;
  location.onclick=()=>{located=!located;text=located?fragment:full;raw=false;draw()};
  const toggle = node('button', '原文', 'source-toggle');
  toggle.type = 'button';
  let raw = false;
  function draw() {
    body.replaceChildren();
    tools.replaceChildren();
    if(unavailable)tools.append(node('small','定位失效 · 已打开全文'));
    else if(target.locator){location.textContent=located?'查看全文':'返回引用位置';tools.append(location);}
    if (format && text.trim()) {
      toggle.textContent = raw ? '预览' : '原文';
      tools.append(toggle);
      if (!raw) {
        if (!located && ['html', 'htm'].includes(ext))
          interactiveReport(text, body, tools, draw);
        try {
          const result = format(text, body, tools);
          if (result) body.append(result);
          return;
        } catch {
          body.append(node('p', '无法解析格式，以下为原文。'));
        }
      }
    }
    if (ext === 'eps') body.append(node('p', '未找到内嵌位图，以下为 EPS 原文。'));
    body.append(node('pre', text, 'source-text'));
  }
  toggle.onclick = () => { raw = !raw; draw(); };
  draw();
}
