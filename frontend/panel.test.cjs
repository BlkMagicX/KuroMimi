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
            attachments: ['appendix_a.md','appendix_b.md'],
          },
        ],
        contextSchema:2,
        leaves: { alpha: { verdict: 'support', included: true,sourceRevision:'revision',evidence:['outputs/alpha/table.csv'],
          evidenceState:{'outputs/alpha/table.csv':{status:'verified',revision:'r1'}},
          knowledge:{claims:[{statement:'公式 $x_1$',conditions:'A',limitations:'B',evidenceRefs:[{file:'table.csv',locator:'rows:2 cols:分数'}]}]} } },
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
        chats: [{experiment:'@mainline-1',edition:1,binding:'main-chat',note:'test',state:'ready'}],
        archived: [],
      };
      const tool = (params) => {
        const { name, arguments: args } = params;
        calls.push(name);
        if (name === 'panel_session' && window.testLease) {
          const {action, panelSession: id} = args;
          const key = (sidecar ? 'agy:' : 'codex:') + id;
          window.leaseKey = key;
          if (action === 'claim') localStorage.setItem(key, id);
          if (action === 'release' && localStorage.getItem(key) === id) localStorage.removeItem(key);
          calls.push('lease:' + action);
          return {structuredContent: {active: localStorage.getItem(key) === id}};
        }
        const files = {
          'appendix_a.md':'# Appendix A', 'appendix_b.md':'# Appendix B',
          'motion.html':'<style>button{color:rgb(2, 34, 56)}</style><canvas id="c"></canvas><button id="play">播放</button><script>const ctx=document.querySelector("canvas").getContext("2d");ctx.fillRect(0,0,20,20);document.querySelector("button").onclick=e=>e.target.textContent="暂停"</scr'+'ipt>',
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
            chat_list: { chats:data.chats, pins: data.pins },
            explore_files: {files:{'alpha/table.csv':12,'beta/table.csv':24,'beta/notes.md':18}},

            published_policy: {id:data.id,revision:'revision-1',policy:{extensions:['abc'],manual:['alpha/.example.md']}},
            published_files: {
              canPublish:true,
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
            explore_read: { data: bytes || btoa('doc') },
            monitor_frame: args.component==='gpu' ? {
              devices:[{index:0,name:'RTX A6000',usedMiB:812,totalMiB:49140,utilization:85,temperature:57,power:70,limit:300}],
              processes:[{pid:42,user:'demo',cpu:19.3,mem:18.8,time:'43:10',command:'python3',devices:[0]}]
            } : {
              experiments:data.experiments,experiment:args.experiment||'alpha',selected:args.experiment||'alpha',connected:true,running:true,
              tasks:[{id:'%1',command:'python3',running:true},{id:'%2',command:'bash'}],
              frames:[{cols:80,rows:24,text:args.pane==='%2'?'':'epoch 12',cursor:[0,1]}]
            },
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
          if (window.openFailure === 'missing') send({id,error:{code:-32601,message:'unsupported'}});
          else send({ id, result: { success: !window.openFailure } });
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
    await page.locator('.km-svg-leaf-node[aria-label="alpha"]').dispatchEvent('click');
    await page.locator('.km-context summary').click();
    await page.locator('.km-knowledge .katex').first().waitFor();
    await page.locator('.km-knowledge .km-source-item').first().click();
    const snippet=page.locator('.km-inspector .km-inline-preview');
    await snippet.locator('table').waitFor();
    assert.equal(await snippet.locator('tbody tr').count(),1);
    assert.equal(await snippet.locator('tbody td').last().innerText(),'2');
    await snippet.getByText('查看全文').click();
    assert.equal(await snippet.locator('tbody tr').count(),2);
    await page.locator('.km-knowledge').getByText('整理结论').click();
    await page.locator('.km-knowledge textarea').first().fill('draft');
    await page.getByRole('button',{name:'移除引用 table.csv'}).click();
    await page.getByRole('combobox',{name:'为结论添加证据'}).selectOption('outputs/alpha/table.csv');
    await page.getByRole('textbox',{name:'原文位置'}).fill('L1');
    await page.locator('.km-knowledge').getByText('取消').click();
    assert.equal(await page.evaluate(()=>calls.includes('explore_leaf_save')),false);
    console.log('PASS knowledge math, row and column locator, full file fallback, edit cancellation');
    const inspector = page.locator('.km-inspector');
    await inspector.getByRole('button',{name:'管理实验 alpha'}).click();
    await inspector.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    await inspector.getByRole('menu').waitFor({state:'hidden'});
    const conclusionBlock=inspector.locator('.km-inspector-block').filter({hasText:'实验结论'}).last();
    await conclusionBlock.getByRole('button',{name:'编辑',exact:true}).click();
    const pick=page.waitForEvent('filechooser');
    await conclusionBlock.getByRole('button',{name:'导入文件'}).click();
    const chooser=await pick;
    assert.equal(chooser.isMultiple(),false);
    await chooser.setFiles({name:'results.md',mimeType:'text/markdown',buffer:Buffer.from('draft $x_2$')});
    await conclusionBlock.locator('textarea').evaluate(el=>el.value);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('textarea')).some(el=>el.value==='draft $x_2$'));
    await conclusionBlock.getByRole('button',{name:'取消',exact:true}).click();
    console.log('PASS native menu dismissal and local Markdown file chooser');
    await inspector.getByRole('button',{name:'查看成果'}).click();
    const outputs = inspector.getByRole('combobox',{name:'选择实验成果'});
    await outputs.selectOption('outputs/alpha/memo.md');
    await inspector.getByRole('button',{name:'收起预览'}).click();
    assert.equal(await outputs.inputValue(),'');
    await outputs.selectOption('outputs/alpha/memo.md');
    await inspector.locator('.km-inline-preview').getByText('Revision',{exact:true}).waitFor();
    await inspector.getByRole('button',{name:'加入关键证据'}).click();
    await inspector.getByText('已选 2 项').waitFor();
    await inspector.getByRole('searchbox',{name:'筛选成果'}).fill('table.csv');
    assert.equal(await outputs.locator('option').count(),2);
    await outputs.selectOption('outputs/alpha/table.csv');
    await inspector.locator('.km-inline-preview table').waitFor();
    await inspector.getByRole('button',{name:'移除所选 memo.md'}).click();
    await inspector.getByText('已选 1 项').waitFor();
    await inspector.getByRole('searchbox',{name:'筛选成果'}).clear();
    assert.equal(await outputs.inputValue(),'');
    await inspector.locator('.km-inline-preview table').waitFor();
    if (process.env.KM_TEST_SHOTS) await page.screenshot({clip:await inspector.boundingBox(),path:join(process.env.KM_TEST_SHOTS,'evidence.png'),animations:'disabled'});
    await inspector.locator('.km-evidence-picker').getByRole('button',{name:'取消'}).click();
    assert.equal(await page.evaluate(()=>calls.includes('explore_leaf_save')),false);
    await page.locator('.km-svg-spine-node').first().dispatchEvent('click');
    const attachments = inspector.getByRole('combobox',{name:'选择主线附件'});
    await attachments.selectOption('attachments/appendix_a.md');
    await inspector.getByText('Appendix A',{exact:true}).waitFor();
    await attachments.selectOption('attachments/appendix_b.md');
    await inspector.getByText('Appendix B',{exact:true}).waitFor();
    assert.equal(await inspector.getByText('Appendix A',{exact:true}).count(),0);
    if (process.env.KM_TEST_SHOTS) await page.screenshot({clip:await inspector.boundingBox(),path:join(process.env.KM_TEST_SHOTS,'attachments.png'),animations:'disabled'});
    await inspector.getByRole('button',{name:'管理对话'}).click();
    await inspector.getByRole('menuitem',{name:'引用实验成果'}).click();
    const dialog = page.getByRole('dialog',{name:'引用实验成果'});
    const results = dialog.getByRole('combobox',{name:'选择成果文件'});
    await results.selectOption('beta/table.csv');
    await dialog.getByRole('searchbox').fill('alpha');
    assert.equal(await results.inputValue(),'');
    assert.equal(await dialog.getByRole('button',{name:'继续'}).isDisabled(),true);
    await results.selectOption('alpha/table.csv');
    await dialog.getByRole('button',{name:'继续'}).click();
    await page.locator('#confirm').getByText('outputs/alpha/table.csv').waitFor();
    await page.locator('#confirm').getByRole('button',{name:'取消'}).click();
    assert.equal(await page.evaluate(()=>calls.includes('chat_cite')),false);
    console.log('PASS Explore attachment switching, grouped evidence, knowledge refs, scoped citation and cancel');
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
    const fileRow = name => page.locator('.sync-tree .browser-item[title$="/' + name + '"]').last();
    const open = name => fileRow(name).click({modifiers:['Alt']});
    const action = (view, name) => view.getByRole('button',{name,exact:true}).click();
    const shot = async name => {
      if (process.env.KM_TEST_SHOTS) await page.screenshot({path:join(process.env.KM_TEST_SHOTS,name+'.png'),animations:'disabled'});
    };
    await tab('Sync');
    await fileRow('figure.png').waitFor();
    await action(page,'成果范围');
    await page.getByRole('menuitem',{name:'配置格式和手动例外'}).click();
    const sharing = page.getByRole('dialog',{name:'成果共享设置'});
    assert.equal(await sharing.getByLabel('仅手动查看的文件').inputValue(),'alpha/.example.md');
    await sharing.getByLabel('附加扩展名').fill('h5');
    await action(sharing,'核对修改');
    await page.locator('#confirm').getByText(/自动同步扩展名 h5/).waitFor();
    await action(page.locator('#confirm'),'取消');
    assert.equal(await page.evaluate(()=>calls.filter(v=>v==='published_policy').length),1);
    console.log('PASS cancelled publication settings are read-only');
    const beforeNative = await page.evaluate(() => calls.filter(v => v==='published_read').length);
    await fileRow('figure.png').click();
    await page.waitForFunction(() => calls.some(v => v.startsWith('opened:/cache/') && v.endsWith('/figure.png')));
    assert.equal(await page.evaluate(() => calls.filter(v => v==='published_read').length),beforeNative);
    assert.equal(await dockView.getByRole('tab').count(),0);
    await page.getByRole('button',{name:'文件操作 figure.png'}).last().click();
    await page.getByRole('menuitem',{name:'在面板中预览'}).click();
    await active.locator('canvas').waitFor();
    await action(active, '放大');
    await active.getByText('125%').waitFor();
    assert.equal(await page.evaluate(() => calls.filter(v => v==='native_preview').length),1);
    await action(active,'在宿主中打开');
    await page.waitForFunction(() => calls.some(v => v.startsWith('opened:/cache/') && v.endsWith('/figure.png')));
    await tab('Monitor');
    await page.waitForSelector('#content .device-panel');
    await page.locator('.gpu-jobs button.command').filter({hasText:'python3'}).waitFor();
    await page.locator('.terminal-host .xterm-rows').filter({hasText:'epoch 12'}).waitFor();
    await shot('monitor-fixture');
    const taskPane=page.getByRole('combobox',{name:'任务窗格'});
    await taskPane.selectOption('%2');
    await page.getByText('此会话暂无实验输出',{exact:true}).waitFor();
    await taskPane.selectOption('%1');
    await page.locator('.terminal-host .xterm-rows').filter({hasText:'epoch 12'}).waitFor();
    console.log('PASS GPU process name, terminal output, empty pane and switching tasks');
    await tab('Settings');
    const transport=page.getByRole('combobox',{name:'连接方式'});
    assert.equal(await transport.evaluate(el=>el.tagName),'SELECT');
    await transport.selectOption('windows-wsl');
    assert.equal(await transport.inputValue(),'windows-wsl');
    await page.waitForFunction(()=>!document.querySelector('main').inert);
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
    await dockView.getByRole('tab',{name:'table.csv'}).click();
    assert.equal(await active.getByPlaceholder('搜索表格').inputValue(),'beta');
    await shot('tabs');
    await dockView.getByRole('tab',{name:'figure.png'}).click();
    await action(active,'125%');
    const tabs = dockView.getByRole('tab');
    const titles = () => tabs.allTextContents();
    await tabs.first().dragTo(tabs.last());
    assert.deepEqual(await titles(),['conclusion.md','table.csv','figure.png']);
    await action(dockView,'关闭 figure.png');
    await active.getByText('beta',{exact:true}).waitFor();
    await open('memo.md');
    await tabs.last().click({button:'middle'});
    assert.deepEqual(await titles(),['conclusion.md','table.csv']);
    await open('memo.md');
    await tabs.nth(1).click({button:'right'});
    await page.getByRole('menuitem',{name:'关闭右侧标签页'}).click();
    assert.deepEqual(await titles(),['conclusion.md','table.csv']);
    await tabs.last().click({button:'right'});
    await page.getByRole('menuitem',{name:'关闭其他标签页'}).click();
    assert.deepEqual(await titles(),['table.csv']);
    assert.equal(await active.getByPlaceholder('搜索表格').inputValue(),'beta');
    console.log('PASS native first, explicit embedded, native selects, reorder, middle close, close-right and close-others');
    await page.evaluate(()=>{window.originalOpen=window.open;window.open=()=>null});
    await tabs.last().click({button:'right'});
    await page.getByRole('menuitem',{name:'移至独立窗口'}).click();
    assert.deepEqual(await titles(),['table.csv']);
    await action(active,'在独立窗口中预览');
    await page.locator('dialog.preview-dialog table').waitFor();
    await page.keyboard.press('Escape');
    await action(active,'在独立标签页中预览');
    await action(page.locator('.preview-tab'),'返回工作区');
    await page.locator('.preview-shelf button').click();
    await action(page.locator('.preview-tab'),'关闭预览');
    await page.evaluate(()=>{window.open=window.originalOpen});
    await open('memo.md');
    await active.getByText('Revision',{exact:true}).waitFor();
    const popupReady = page.waitForEvent('popup');
    await tabs.last().dragTo(fileRow('table.csv'));
    const moved = await popupReady;
    await moved.getByText('Revision',{exact:true}).waitFor();
    assert.deepEqual(await titles(),['table.csv']);
    await moved.close();
    console.log('PASS moving a tab to a new window and retaining it when blocked');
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
    await page.evaluate(()=>window.openFailure='reject');
    await page.getByRole('button',{name:'文件操作 memo.md'}).last().click();
    await page.getByRole('menuitem',{name:'查看修改'}).click();
    await active.locator('.patch .added').waitFor();
    assert.equal((await active.locator('.patch .removed').innerText()).trim(),'-old');
    await fileRow('broken.json').click();
    await active.getByText('无法解析格式，以下为原文。').waitFor();
    await page.getByRole('button', {name:'文档',exact:true}).click();
    await page.evaluate(()=>window.openFailure='missing');
    await fileRow('chart.HTML').click();
    await active.locator('.math-inline .katex').waitFor();
    assert.equal(await active.locator('script,iframe,style,img[src],a[href]').count(),0);
    assert.equal(await page.evaluate(()=>!!window.reportRan),false);
    await action(active,'授权外部资源');
    await page.locator('#confirm').getByText(/https:\/\/invalid\.test/).waitFor();
    await action(page.locator('#confirm'),'取消');
    assert.equal(await active.locator('iframe').count(),0);
    assert.equal(await page.evaluate(()=>!!window.reportRan),false);
    console.log('PASS declined external origins do not start interactive reports');
    await page.emulateMedia({colorScheme:'dark'});
    await shot('report');
    const natives = await page.evaluate(()=>calls.filter(c=>c==='native_preview').length);
    await fileRow('motion.html').click();
    await action(active,'运行交互');
    assert.equal(await page.evaluate(()=>calls.filter(c=>c==='native_preview').length),natives);
    const frame=active.frameLocator('iframe');
    assert.equal(await active.locator('iframe').getAttribute('sandbox'),'allow-scripts');
    await frame.getByRole('button',{name:'播放'}).click();
    await frame.getByRole('button',{name:'暂停'}).waitFor();
    assert.equal(await frame.locator('canvas').evaluate(el=>el.getContext('2d').getImageData(2,2,1,1).data[3]),255);
    assert.equal(await frame.locator('button').evaluate(el=>getComputedStyle(el).color),'rgb(2, 34, 56)');
    await tabs.nth(0).click();
    await tabs.last().click();
    await frame.getByRole('button',{name:'暂停'}).waitFor();
    await action(active,'返回静态预览');
    assert.equal(await active.locator('iframe').count(),0);
    console.log('PASS capability rejection, isolated HTML, canvas, style, interaction and tab state');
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
      await action(dock,'关闭 conclusion.md');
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
    await agy.waitForFunction(() => window.preview?.uri.endsWith('/figure.png'));
    assert.equal(await agy.evaluate(() => window.preview.tabType), 'fileView');
    assert.equal(await dock.isVisible(),false);
    assert.deepEqual(await previewCounts(),[1,1,2]);
    await figure.click({modifiers:['Alt']});
    await dock.locator('canvas').waitFor();
    await action(dock,'返回文件列表');
    await doc.click({modifiers:['Alt']});
    await dock.getByText('Result',{exact:true}).waitFor();
    assert.equal(await dock.getByRole('tab').count(),2);
    await action(dock,'关闭 conclusion.md');
    await dock.locator('canvas').waitFor();
    await action(dock,'关闭 figure.png');
    assert.deepEqual(await previewCounts(),[1,1,4]);
    await agy.evaluate(() => {
      sidecar.ui.toggleAuxPane = () => {
        calls.push('pane');
        return new Promise(resolve => setTimeout(() => {window.paneReady = true; resolve(true);}, 3200));
      };
    });
    await doc.dblclick();
    await agy.waitForFunction(() => window.paneReady);
    assert.equal(await dock.isVisible(), false);
    assert.deepEqual(await previewCounts(), [2, 2, 4]);
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); return false;};});
    await inline();
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); throw Error('no pane');};});
    await inline();
    assert.deepEqual(await previewCounts(), [4, 4, 6]);
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); return new Promise(()=>{});};});
    await doc.click();
    await dock.getByText('Result',{exact:true}).waitFor({timeout:11000});
    assert.deepEqual(await previewCounts(), [5, 5, 7]);
    await action(dock,'关闭 conclusion.md');
    console.log('PASS AGY Sync single preview: global sidebar, conversation, delayed response, rejection and timeout');
    // Each window keeps its own lease and can recover after suspension.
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
    const lastPanel = await openPanel('agy/Monitor');
    for (const [old, current] of [[firstPanel,nextPanel],[otherHost,lastPanel]]) {
      assert(await old.locator('main').isVisible());
      assert(await current.locator('main').isVisible());
      assert.notEqual(await old.evaluate(() => leaseKey), await current.evaluate(() => leaseKey));
      const before = await old.evaluate(() => {
        localStorage.removeItem(leaseKey);
        return calls.filter(c => c === 'lease:claim').length;
      });
      await old.waitForFunction(count => calls.filter(c => c === 'lease:claim').length > count, before);
      for (const pane of [old, current]) {
        assert(await pane.locator('main').isVisible());
        assert(await pane.evaluate(() => localStorage.getItem(leaseKey) && !calls.includes('close')));
        assert.equal(await pane.evaluate(() => calls.filter(c => c === 'panel_start').length), 1);
      }
    }
    await context.close();
    console.log('PASS independent panel windows and automatic lease recovery across clients');
    assert.deepEqual(errors, []);
    console.log('PASS panel startup, navigation, preview, refresh, zoom and drafts');
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
