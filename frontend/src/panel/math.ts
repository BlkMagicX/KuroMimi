import { node } from './panel';

// Claim TeX before Markdown handles backslashes, emphasis or line breaks.
// Marked still owns code spans and fences. Only KaTeX can create math DOM.
const start = /[$]|\\(?:[[(]|begin\{(?:equation|align|gather|multline|alignat|aligned|gathered|[bpvV]?matrix|cases|CD)\*?\})/;
const formula = /^(?:\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\\begin\{(equation|align|gather|multline|alignat|aligned|gathered|[bpvV]?matrix|cases|CD)(\*?)\}[\s\S]*?\\end\{\1\2\}|\$(?![\s$])(?:\\[^\n]|[^\\$\n])+?(?<!\s)\$(?!\d))/;
export function typeset(raw: string, bare = false) {
  const env = raw.startsWith('\\begin{');
  const block = bare || env || raw.startsWith('$$') || raw.startsWith('\\[');
  const cut = bare || env ? 0 : raw.startsWith('$') && !block ? 1 : 2;
  const span = node('span', null, block ? 'math-block' : 'math-inline');
  try {
    katex.render(cut ? raw.slice(cut, -cut) : raw, span, {
      displayMode: block, output: 'htmlAndMathml', trust: false, strict: 'ignore',
      maxSize: 16, maxExpand: 500,
    });
  } catch {
    span.classList.add('math-source');
    span.title = '公式未能排版，已保留 LaTeX 原文';
    span.textContent = raw;
  }
  return span;
}

export function markdownMath(text: string, sanitize: (html: string) => HTMLElement) {
  const expressions: string[] = [];
  const parser = new marked.Marked({
    extensions: [{
      name: 'tex', level: 'inline',
      start: (s: string) => s.search(start),
      tokenizer(s: string) {
        const raw = formula.exec(s)?.[0];
        if (raw) return { type: 'tex', raw };
      },
      renderer: ({ raw }) => '\ue010' + (expressions.push(raw) - 1) + '\ue011',
    }],
  });
  const article = sanitize(parser.parse(text));
  if (expressions.length) replaceMath(article, (s) => s.split(/\ue010(\d+)\ue011/g).map((part, i) =>
    i % 2 && expressions[part] ? typeset(expressions[part]) : part));
  return article;
}

function replaceMath(article: HTMLElement, split: (s: string) => (string | HTMLElement)[]) {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!text.parentElement.closest('pre,code,kbd,samp') && /[\ue010$\\]/.test(text.data)) nodes.push(text);
  }
  for (const text of nodes) text.replaceWith(...split(text.data));
}

// HTML reports already have structure, so only visit their sanitized text.
export function reportMath(article: HTMLElement) {
  replaceMath(article, (s) => {
    const parts: (string | HTMLElement)[] = [];
    let pos = 0;
    for (const match of s.matchAll(new RegExp(start, 'g'))) {
      const i = match.index;
      if (i < pos || s[i - 1] === '\\') continue;
      const raw = formula.exec(s.slice(i))?.[0];
      if (!raw) continue;
      parts.push(s.slice(pos, i), typeset(raw));
      pos = i + raw.length;
    }
    return [...parts, s.slice(pos)];
  });
  return article;
}

export function texArticle(text: string) {
  const article = node('article');
  const content = text.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/)?.[1] ?? text;
  if (!start.test(content)) article.append(typeset(content.trim(), true));
  else {
    const prose = node('div', content.trim(), 'tex-prose');
    article.append(prose);
    reportMath(article);
  }
  return article;
}
