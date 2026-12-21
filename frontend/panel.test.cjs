const { chromium } = require('playwright'),
  assert = require('assert');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, cpSync, copyFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
function panel(sidecar = false) {
  const root = mkdtempSync(join(tmpdir(), 'km-panel-'));
  try {
    const exe = join(__dirname, '../backend/target/debug/kuromimi-mcp');
    const plugin = join(__dirname, '../plugins/kuromimi');
    if (sidecar) {
      cpSync(join(plugin, 'ui'), join(root, 'ui'), {recursive:true});
      cpSync(join(plugin, "assets"), join(root, "assets"), {recursive:true});
      cpSync(join(__dirname, '../adapters/agy/plugins/kuromimi'), root, {recursive:true});
      const binary = join(root, 'kuromimi-mcp');
      copyFileSync(exe, binary);
      const input = JSON.stringify({jsonrpc:'2.0', id:1, method:'sidecar/html', params:{module:'Sync'}}) + '\n';
      const response = execFileSync(binary, ['--sidecar'], {
        input, env: {...process.env, KUROMIMI_HOME: join(root,'home')}, encoding:'utf8', maxBuffer: 16 << 20,
      });
      const reply = JSON.parse(response); if (reply.error) throw Error(reply.error.message); return reply.result;
    }
    const input = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'resources/read',
      params: { uri: 'ui://kuromimi/workspace-' + require('../plugins/kuromimi/plugin.json').version + '.html' },
    }) + '\n';
    const response = execFileSync(exe, ['--plugin-dir', join(__dirname, '../plugins/kuromimi')], {
      input, env: { ...process.env, KUROMIMI_HOME: root },
      encoding: 'utf8', maxBuffer: 16 << 20,
    });
    return JSON.parse(response).result.contents[0].text;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
(async () => {
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 1536, height: 1000 } });
    const errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.log(e.message, e.stack.slice(0, 310));
    });
    page.on('console', (e) => {
      if (e.type() === 'error') console.log(e.text().slice(0, 100));
    });
    const host = (sidecar = false) => {
      window.calls = [];

      const send = (v) => parent.postMessage({ jsonrpc: '2.0', ...v }, '*');
      const profile = {
        servers: { demo: { transport: 'linux' } },
        pinned: { server: 'demo', workspace: '/demo' },
      };
      const data = {
        workspace: '/demo',
        id: 'test',
        experiments: ['alpha', 'beta'],
        versions: [
          {
            version: 1,
            summary: 'line',
            date: '2026',
            experiments: ['alpha', 'beta'],
            baseline: true,
            attachments: [],
          },
        ],
        leaves: { alpha: { verdict: 'support', included: true } },
        conclusions: { alpha: 'result' },
        pins: { chat: [], experiment: [] },
        goal: 'goal',
        revision: '1',
        role: 'full',
        allowed: true,
        isAdmin: true,
        environment: 'system',
        sync: { supported: true, enabled: false, excluded: [] },
        running: [],
        chats: [],
        archived: [],
      };
      const tool = (params) => {
        const { name, arguments: args } = params;
        calls.push(name);
        if (name === 'panel_session' && window.testLease) {
          const {action, panelSession: id} = args;
          const key = sidecar ? 'agy' : 'codex';
          if (action === 'claim') localStorage.setItem(key, id);
          if (action === 'release' && localStorage.getItem(key) === id) localStorage.removeItem(key);
          calls.push('lease:' + action);
          return {structuredContent: {active: localStorage.getItem(key) === id}};
        }
        const files = {
          'chart.HTML':'<h1>实验记录</h1><p>结果 $x^2$</p><script>window.reportRan=true</scr'+'ipt><img src="https://invalid.test/a.png" onerror="window.reportRan=true"><iframe></iframe>',
          'conclusion.md':'# Result\n\n模型的误差为 $x_i^2$，价格 $12 和 $20，转义 \\$5。\n\n$$\n\\begin{aligned}a&=b+c\\\\d&=\\frac{1}{2}\\end{aligned}\n$$\n\n> 数据说明\n\n\`$literal$\`\n\n~~~js\nconst v = "$code$";\n~~~\n\n|方法|分数|\n|---|---|\n|A|42|\n\n$\\unknownMacro$',
          'table.csv':'方法,分数\n"alpha,1",10\nbeta,2',
          'notebook.ipynb':JSON.stringify({cells:[{cell_type:'markdown',source:['$x$']},{cell_type:'code',source:'ABC',outputs:[{data:{'text/latex':'$y$'}}]}]}),
          'records.jsonl':'{"a":2}\n{"a":1}',
          'broken.json':'{a',
          'matrix.md':'$$\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}$$\n\n$$'+ 'x+'.repeat(140) + 'y$$',
          'page.csv':'id,name\n'+Array.from({length:125},(_,i)=>i+',row_'+i).join('\n'),
          'memo.md':'# Revision',
          'formula.tex':'\\frac{a}{b}',
        };
        const encoded = {...Object.fromEntries(Object.entries(files).map(([k,v])=>[k,btoa(String.fromCharCode(...new TextEncoder().encode(v)))])),...window.samples};
        const bytes = encoded[args.path?.split('/').pop()] || '';
        const result =
          {
            layout_prepare: { issues: [], history: {} },
            panel_session: { active: true },
            panel_start: { ...data, overview: data },
            list_servers: profile,
            explore_state: data,
            chat_list: { chats: [], pins: data.pins },
            published_files: {
              ...data,
              ...data.sync,
              listing: 'token',
              versionCount: 1,
              files: args.experiment ? Object.keys(encoded).map(key=>({
                path:args.experiment+'/'+key,size:atob(encoded[key]).length,diff:key==='memo.md',
              })) : [],
            },
            published_read: { data:bytes, size:atob(bytes).length },
            review_diff: {patch:'@@ -1 +1 @@\n-old\n+new'},
            native_preview: { path: '/cache/' + args.path },
            activity_panel: { items: {}, members: {} },
            explore_read: { data: btoa('doc') },
            monitor_frame: { devices: [], processes: [] },
          }[name] || {};
        return { structuredContent: result };
      };
      if (sidecar) {
        window.sidecar = {ui:{}, fetch: async (_, options) => ({
          ok: true, json: async () => tool(JSON.parse(options.body)),
        })};
        return;
      }
      window.addEventListener('message', (e) => {
        const { method, id, params } = e.data;
        if (method === 'ui/initialize') {
          send({ id, result: {} });
          send({ method: 'ui/notifications/tool-result', params: { structuredContent: profile } });
          return;
        }
        if (method === 'openai/files/open') {
          calls.push('opened:' + params.path);
          send({ id, result: { success: true } });
          return;
        }
        if (method !== 'tools/call') return;
        send({ id, result: tool(params) });
      });
    };
    await page.setContent('<!doctype html><script>(' + host + ')()</script>' + panel());
    await page.waitForSelector('.km-svg-leaf-node');
    await page.locator('.km-inline-preview article').first().waitFor();
    assert(!(await page.evaluate(() => calls)).some((v) => v === 'explore_state' || v === 'chat_list'));
    await page.locator('.km-svg-scroll').dispatchEvent('wheel', { deltaY: -100, clientX: 450, clientY: 300 });
    const zoom = () => page.locator('.km-svg-scroll').evaluate((n) => n.style.getPropertyValue('--zoom'));
    const first = await zoom();
    assert(+first > 1);
    await page.locator('.km-svg-leaf-node').last().dispatchEvent('click');
    await page.getByText('添加实验目的', { exact: false }).first().click();
    await page.locator('.km-inspector-pane textarea').fill('draft');
    const tab = async (name) => page.locator('nav [data-page="' + name + '"]').click();
    const pdfSource = await b.newPage();
    await pdfSource.setContent('<p>First page</p><p style="break-before:page">Second page</p>');
    const pdf = await pdfSource.pdf();
    await pdfSource.close();
    const { zipSync } = require('fflate');
    const docx = zipSync({ 'word/document.xml': Buffer.from('<doc><p><t>Word sample</t></p></doc>') });
    const samples = {
      'figure.png':'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'paper.pdf':pdf.toString('base64'),
      'word.docx':Buffer.from(docx).toString('base64'),
    };
    await page.evaluate(samples => window.samples = samples, samples);
    const dockView = page.locator('#reader-dock');
    const active = dockView.locator('.reader-pane:visible');
    const open = async name => page.locator('.sync-tree .browser-item[title$="/' + name + '"]').last().click();
    const action = (view, name) => view.getByRole('button',{name,exact:true}).click();
    const shot = async name => {
      if (process.env.KM_TEST_SHOTS) await page.screenshot({path:join(process.env.KM_TEST_SHOTS,name+'.png')});
    };
    await tab('Sync');
    await open('figure.png');
    await active.locator('canvas').waitFor();
    await action(active, '放大');
    await active.getByText('125%').waitFor();
    assert.equal(await page.evaluate(() => calls.includes('native_preview')),false);
    await action(active,'在宿主中打开');
    await page.waitForFunction(() => calls.some(v => v.startsWith('opened:/cache/') && v.endsWith('/figure.png')));
    await tab('Monitor');
    await page.waitForSelector('#content .device-panel');
    await tab('Settings');
    await tab('Explore');
    assert.equal(await page.locator('.km-inspector-pane textarea').inputValue(), 'draft');
    await page.evaluate(() => window.__kuromimiRefreshWorkbench());
    assert.equal(await zoom(), first);
    assert.equal(await page.locator('.km-inspector-pane textarea').inputValue(), 'draft');
    await tab('Sync');
    await active.getByText('125%').waitFor();
    await open('conclusion.md');
    await active.locator('.math-block .katex').waitFor();
    assert.equal(await active.locator('.math-inline .katex').count(),1);
    assert.equal(await active.locator('.math-source').count(),1);
    assert.equal(await active.locator('code .katex').count(),0);
    assert.match(await active.innerText(),/\$12.*\$20/);
    await shot('article');
    await action(active,'原文');
    await active.locator('pre.source-text').getByText('模型',{exact:false}).waitFor();
    await action(active,'预览');
    await action(active,'展开预览');
    await action(active,'恢复分栏');
    const countReads = () => page.evaluate(() => calls.filter(v => v==='published_read').length);
    const beforeDetach = await countReads();
    const detach = async label => {
      const ready = page.waitForEvent('popup');
      await action(active,label);
      const child = await ready;
      child.setDefaultTimeout(6000);
      child.on('pageerror',e=>errors.push(e.message));
      return child;
    };
    const child = await detach('在独立标签页中预览');
    await child.locator('.math-block .katex').waitFor();
    await action(child,'原文');
    await active.locator('.katex').first().waitFor();
    assert.equal(await countReads(),beforeDetach);
    await open('table.csv');
    await active.getByPlaceholder('搜索表格').fill('beta');
    assert.equal(await active.locator('tbody tr').count(),1);
    const tableWindow = await detach('在独立窗口中预览');
    await tableWindow.locator('table').waitFor();
    await action(tableWindow,'分数');
    assert.equal(await tableWindow.locator('tbody td').first().textContent(),'beta');
    await tableWindow.getByPlaceholder('搜索表格').fill('alpha');
    assert.equal(await active.getByPlaceholder('搜索表格').inputValue(),'beta');
    await action(tableWindow,'关闭预览');
    await child.close();
    await open('figure.png');
    assert.equal(await dockView.getByRole('tab').count(),3);
    await active.getByText('125%').waitFor();
    await action(active,'125%');
    await action(active,'关闭预览');
    await active.getByText('beta',{exact:true}).waitFor();
    await page.evaluate(()=>{window.originalOpen=window.open;window.open=()=>null});
    await action(active,'在独立窗口中预览');
    await page.locator('dialog.preview-dialog table').waitFor();
    await page.keyboard.press('Escape');
    await action(active,'在独立标签页中预览');
    await action(page.locator('.preview-tab'),'返回工作区');
    await page.locator('.preview-shelf button').click();
    await action(page.locator('.preview-tab'),'关闭预览');
    await page.evaluate(()=>{window.open=window.originalOpen});
    await open('paper.pdf');
    await active.locator('canvas').waitFor();
    await action(active,'下一页');
    await action(active,'切换文字视图');
    await active.getByText('Second page',{exact:false}).waitFor();
    const paperWindow = await detach('在独立窗口中预览');
    await paperWindow.locator('canvas').waitFor();
    await paperWindow.getByText('1 / 2').waitFor();
    await active.getByText('2 / 2').waitFor();
    await paperWindow.close();
    await open('word.docx');
    await active.getByText('Word sample').waitFor();
    await open('notebook.ipynb');
    await active.locator('.notebook-cell .katex').first().waitFor();
    assert.equal(await active.locator('.katex').count(),2);
    await open('formula.tex');
    await active.locator('.math-block .katex').waitFor();
    await open('records.jsonl');
    await active.locator('table').waitFor();
    await open('matrix.md');
    await active.locator('.katex .mtable').first().waitFor();
    assert.equal(await active.locator('.math-block .katex').count(),2);
    assert(await active.locator('.math-block').last().evaluate(el=>el.scrollWidth>el.clientWidth));
    await open('page.csv');
    await action(active,'下一页');
    assert.equal(await active.locator('tbody tr').count(),25);
    await action(active,'上一页');
    assert.equal(await active.locator('tbody tr').count(),100);
    await page.getByRole('button',{name:'文件操作 memo.md'}).last().click();
    await page.getByRole('menuitem',{name:'查看修改'}).click();
    await active.locator('.patch .added').waitFor();
    assert.equal((await active.locator('.patch .removed').innerText()).trim(),'-old');
    await open('broken.json');
    await active.getByText('无法解析格式，以下为原文。').waitFor();
    await page.getByRole('button', {name:'文档',exact:true}).click();
    await open('chart.HTML');
    await active.locator('.math-inline .katex').waitFor();
    assert.equal(await active.locator('script,iframe,style,img[src],a[href]').count(),0);
    assert.equal(await page.evaluate(()=>!!window.reportRan),false);
    await page.emulateMedia({colorScheme:'dark'});
    await shot('report');
    console.log('PASS offline math, reports, documents, tabs, native handoff, popups and blocked popups');
    const agy = await b.newPage({viewport:{width:360,height:840}});
    agy.setDefaultTimeout(6500);
    agy.on('pageerror', e => {errors.push(e.message);console.log(e.message);});
    await agy.setContent(panel(true).replace('<script src="/preload.js"></script>', () => '<script>(' + host + ')(true)</script>'));
    await agy.evaluate(samples => window.samples = samples, samples);
    await agy.locator('.sync-tree .exp-toggle').first().click();
    const doc = agy.locator('.sync-tree [title$="/conclusion.md"]').last();
    const dock = agy.locator('#reader-dock');
    const inline = async (native=false) => {
      await doc.click();
      await dock.getByText('Result', {exact:true}).waitFor();
      if(native) await action(dock,'在宿主中打开');
      await dock.locator('[aria-label="关闭预览"]').click();
      await doc.waitFor();
    };
    const previewCounts = () => agy.evaluate(() => ['native_preview', 'pane', 'published_read']
      .map(name => calls.filter(v => v === name).length));
    await inline();
    assert.deepEqual(await previewCounts(), [0, 0, 1]);
    // An unbound sidebar can expose the API but open a separate full-screen tab.
    await agy.evaluate(() => {
      sidecar.ui.toggleAuxPane = p => {calls.push('pane'); window.preview = p;};
    });
    await inline();
    assert.deepEqual(await previewCounts(), [0, 0, 2]);
    await agy.evaluate(() => {sidecar.conversationId = 'test';});
    const figure = agy.locator('.sync-tree [title$="/figure.png"]').last();
    await figure.click();
    await dock.locator('canvas').waitFor();
    await action(dock,'返回文件列表');
    await doc.click();
    assert.equal(await dock.getByRole('tab').count(),2);
    await action(dock,'关闭预览');
    await dock.locator('canvas').waitFor();
    await action(dock,'在宿主中打开');
    await agy.waitForFunction(() => window.preview?.uri.endsWith('/figure.png'));
    assert.equal(await agy.evaluate(() => window.preview.tabType), 'fileView');
    assert.equal(await dock.isVisible(), true);
    await action(dock,'关闭预览');
    assert.deepEqual(await previewCounts(), [1, 1, 4]);
    await agy.evaluate(() => {
      sidecar.ui.toggleAuxPane = () => {
        calls.push('pane');
        return new Promise(resolve => setTimeout(() => {window.paneReady = true; resolve(true);}, 3200));
      };
    });
    await doc.click();
    await action(dock,'在宿主中打开');
    await agy.waitForFunction(() => window.paneReady);
    assert.equal(await dock.isVisible(), true);
    await action(dock,'关闭预览');
    assert.deepEqual(await previewCounts(), [2, 2, 5]);
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); return false;};});
    await inline(true);
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); throw Error('no pane');};});
    await inline(true);
    assert.deepEqual(await previewCounts(), [4, 4, 7]);
    console.log('PASS AGY Sync single preview: global sidebar, conversation, delayed response and rejection');
    // Separate instances of the same host must yield even across module entrypoints.
    const context = await b.newContext();
    const markup = [panel(), panel(true)];
    await context.route('https://panel.test/**', route => {
      const [, client, module] = new URL(route.request().url()).pathname.split('/');
      const sidecar = client === 'agy';
      const script = '<script>window.testLease=true;window.openai={requestClose:()=>calls.push("close")};(' +
        host + ')(' + sidecar + ')</script>';
      const html = markup[Number(sidecar)].replace(/data-module="\w+"/, 'data-module="' + module + '"');
      return route.fulfill({contentType:'text/html',body:sidecar ?
        html.replace('<script src="/preload.js"></script>', () => script) : '<!doctype html>' + script + html});
    });
    async function openPanel(path) {
      const pane = await context.newPage();
      pane.on('pageerror', e => errors.push(e.message));
      pane.setDefaultTimeout(6500);
      await pane.goto('https://panel.test/' + path);
      await pane.waitForFunction(() => calls.includes('panel_start'));
      return pane;
    }
    const firstPanel = await openPanel('codex/Explore');
    const otherHost = await openPanel('agy/Explore');
    const nextPanel = await openPanel('codex/Sync');
    await firstPanel.waitForFunction(() => calls.includes('close'));
    assert(await otherHost.locator('main').isVisible());
    const lastPanel = await openPanel('agy/Monitor');
    for (const [old, current] of [[firstPanel,nextPanel],[otherHost,lastPanel]]) {
      await old.locator('main').waitFor({state:'hidden'});
      assert(await current.locator('main').isVisible());
      assert(!await old.getByText('在这里接管').count());
      await old.evaluate(() => window.dispatchEvent(new Event('focus')));
      await old.locator('main').waitFor({state:'visible'});
      await current.locator('main').waitFor({state:'hidden'});
      assert.equal(await old.evaluate(() => calls.filter(c => c === 'panel_start').length), 1);
    }
    await context.close();
    console.log('PASS automatic panel handoff, focus return, cross-module and client isolation');
    assert.deepEqual(errors, []);
    console.log('PASS panel startup, navigation, preview, refresh, zoom and drafts');
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
