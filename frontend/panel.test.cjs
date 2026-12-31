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
      if (window.continueFixture) {
        data.versions[0].experiments=['alpha'];
        Object.assign(data.leaves.alpha,{experimentId:'old',lineageId:'old'});
        data.versions.push({version:2,experiments:[],baseline:true,attachments:[]},
          {version:3,experiments:['beta'],baseline:true,attachments:[]});
        data.experiments=['beta'];
        data.chats=[{experiment:'alpha',note:'question',edition:1,binding:'old-chat',state:'ready',environment:'prior-env'}];
      }
      const tool = (params) => {
        const { name, arguments: args } = params;
        calls.push(name);
        if (name === 'open_manual') {
          window.manualLaunch = args;
          return {structuredContent:{opened:true}};
        }
        if (name === 'monitor_frame' && args.component === 'terminal' && window.journalFixture)
          return {structuredContent:window.journalFixture(args)};
        if (name === 'explore_prepare' && args.action === 'revise') {
          window.reimport = JSON.parse(args.content);
          return {structuredContent:{ticket:'reimport',confirm:'revise-3'}};
        }
        if (name === 'explore_confirm' && args.ticket === 'reimport') {
          const {version, files} = window.reimport;
          const row = data.versions[version-1];
          row.updated = data.revision = String(Number(data.revision)+1);
          Object.assign(window.reimported ||= {},files);
          return {structuredContent:{version}};
        }
        if (name === 'explore_prepare' && args.action === 'inherit') {
          window.lastPlan=JSON.parse(args.content).continuations[0];
          window.pendingMove=JSON.parse(args.content).movePending;
          return {structuredContent:{ticket:'carry',confirm:'inherit-1'}};
        }
        if (name === 'explore_confirm' && args.ticket==='carry') {
          const plan=window.lastPlan;
          data.experiments.push(plan.target);
          data.versions[2].experiments=data.experiments;
          const parent=data.leaves[plan.experiment];
          data.leaves[plan.target]={experimentId:'new-'+plan.target,lineageId:'old',continuedFrom:parent.experimentId,displayName:plan.label,
            verdict:'active',included:false,evidence:[],hypothesis:plan.hypothesis||'上游验证假设',upstreamChanged:plan.relation==='progress',
            continuation:{source:plan.experiment,version:plan.version,relation:plan.relation,history:plan.history,
              references:plan.references,basis:plan.basis,environment:plan.environment}};
          data.chats.push({experiment:plan.target,note:'existing',edition:3,binding:'chat-'+plan.target,state:'ready',environment:'parent-env'});
          return {structuredContent:{version:3}};
        }
        if (name === 'explore_prepare' && args.action === 'attachments') {
          window.lastAttachment = JSON.parse(args.content);
          return {structuredContent:{ticket:'attachment',confirm:'attachments-1'}};
        }
        if (name === 'explore_confirm' && args.ticket === 'attachment') {
          const {change, files, source, target} = window.lastAttachment;
          const row = data.versions[0];
          const stored = window.currentAttachments ||= {};
          if (change === 'rename') {
            row.attachments[row.attachments.indexOf(source)] = target;
            stored[target] = stored[source];
          } else if (change === 'delete') {
            row.attachments = row.attachments.filter(name => name !== source);
          } else {
            if (change === 'add') row.attachments.push(...Object.keys(files));
            Object.assign(stored, files);
          }
          row.updated = data.revision = String(Number(data.revision)+1);
          return {structuredContent:{version:1}};
        }
        if (name === 'explore_leaf_save') {
          const leaf = data.leaves[args.experiment];
          leaf.evidence = args.evidence;
          data.revision = String(Number(data.revision)+1);
          return { structuredContent:{revision:data.revision, leaf} };
        }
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
        const encoded = {...Object.fromEntries(Object.entries(files).map(([k,v])=>[k,btoa(String.fromCharCode(...new TextEncoder().encode(v)))])),...window.samples,...window.currentAttachments};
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
            explore_read: { data: window.reimported?.[args.path] || bytes || btoa('doc') },
            monitor_frame: args.component==='gpu' ? {
              cpu:{threads:32,usedMiB:8192,totalMiB:32768,utilization:13.4},
              devices:[{index:0,name:'RTX A6000',usedMiB:812,totalMiB:49140,utilization:85,temperature:57,power:70,limit:300},{index:1,name:'RTX A6000',usedMiB:21779,totalMiB:49140,utilization:97}],
              processes:window.testJobs ?? [{pid:42,user:'demo',cpu:19.3,mem:18.8,time:'43:10',script:'sweep.py',command:"python3 -u 'work dir/sweep.py' --seed 17 --labels "+'long-arg-'.repeat(65)+'last',devices:[0,1],gpuUsage:{0:{usedMiB:320,utilization:0},1:{usedMiB:null,utilization:null}}}]
            } : {
              experiments:data.experiments,experiment:args.experiment||'alpha',selected:args.experiment||'alpha',connected:true,running:true,
              pane:args.pane||'%1',
              tasks:[{id:'%1',window:'0',command:'python3',finished:!!window.finished,running:!window.finished}],
              frames:[window.testTerminal ?? {cols:80,rows:24,text:window.finished?'epoch 12'+'\n'.repeat(24)+'Pane is dead (status 0)':'epoch 12',cursor:[0,1]}]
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
    // Exercise the real picker, approval, navigation and private history opt-in.
    const carry=await b.newPage({viewport:{width:1480,height:950}});
    carry.setDefaultTimeout(5000);
    carry.on('pageerror',e=>errors.push(e.message));
    await carry.setContent('<!doctype html><script>window.continueFixture=true;(' + host + ')()</script>' + panel());
    await carry.locator('.km-svg-leaf-node[aria-label="alpha"]').dispatchEvent('click');
    await carry.getByRole('button',{name:'管理实验 alpha'}).click();
    await carry.getByRole('menuitem',{name:'延续至当前主线'}).click();
    const form=carry.getByRole('dialog',{name:'延续实验'});
    assert.equal(await form.getByLabel('实验名称').inputValue(),'alpha');
    assert(await form.getByLabel('实验代码与配置').isChecked());
    assert(!await form.getByLabel('模型与检查点').isChecked());
    assert(!await form.getByLabel('已有实验输出').isChecked());
    await form.getByLabel('模型与检查点').check();
    await form.getByRole('button',{name:'继续'}).click();
    await carry.locator('#confirm [value=ok]').click();
    await carry.locator('.km-inspector[aria-label="实验 alpha--KM3 检查器"]').waitFor();
    assert.equal(await carry.locator('.km-inspector h3').innerText(),'alpha');
    assert.deepEqual(await carry.evaluate(()=>window.lastPlan),{
      experiment:'alpha',version:1,target:'alpha--KM3',label:'alpha',history:true,references:true,
      purpose:true,models:true,code:true,outputs:false,sources:[]
    });
    await carry.locator('.km-svg-leaf-node[aria-label="alpha--KM3"]').dispatchEvent('click');
    assert.equal(await carry.locator('.km-continuation-path').count(),0);
    await carry.locator('.km-continuation-jump').dispatchEvent('click');
    assert.equal(await carry.locator('.km-continuation-path').count(),0);
    await carry.getByRole('button',{name:/已延续至主线 3/}).click();
    await carry.getByRole('button',{name:/新建对话/}).click();
    const prompt=carry.getByRole('dialog',{name:'新建对话'});
    assert.equal(await prompt.getByLabel('Python 环境').inputValue(),'prior-env');
    assert.equal(await prompt.getByLabel('引用历史对话').inputValue(),'');
    await prompt.getByLabel('引用历史对话').selectOption('old-chat');
    await prompt.getByRole('button',{name:'取消'}).click();
    await carry.locator('.km-svg-spine-node').first().dispatchEvent('click');
    assert.equal(await carry.locator('.km-continuation-path').count(),0);
    const docTabs=carry.locator('.km-inspector .km-doc-tabs');
    const reimport=docTabs.getByRole('button',{name:'重新导入'});
    const selectDoc=async files=>{
      const chooser=carry.waitForEvent('filechooser');
      await reimport.click();
      await (await chooser).setFiles(files);
    };
    const revisions=()=>carry.evaluate(()=>calls.filter(n=>n==='explore_confirm').length);
    const before=await revisions();
    await selectDoc([]);
    await selectDoc({name:'empty.md',mimeType:'text/markdown',buffer:Buffer.from('  ')});
    await carry.waitForFunction(()=>!document.querySelector('main').hasAttribute('aria-busy'));
    assert.equal(await revisions(),before);
    for (const [tab,key] of [['主干','mainline.md'],['实验底座','baseline.md'],['演进变量','evolution.md']]) {
      await docTabs.getByRole('button',{name:tab,exact:true}).click();
      const text='# New '+tab;
      await selectDoc({name:'local.markdown',mimeType:'text/markdown',buffer:Buffer.from(text+'\r\n')});
      await carry.locator('.km-inline-preview h1').filter({hasText:'New '+tab}).waitFor();
      const change=await carry.evaluate(()=>window.reimport);
      assert.deepEqual(change.files,{[key]:Buffer.from(text+'\n').toString('base64')});
      assert.equal(change.version,3);
      assert.deepEqual(change.draftTickets,[]);
      assert.equal(await carry.locator('dialog[open]').count(),0);
      assert.equal(await docTabs.locator('.is-active').innerText(),tab);
    }
    assert.equal(await revisions(),before+3);
    await carry.locator('.km-svg-spine-node').last().dispatchEvent('click');
    assert.equal(await reimport.count(),0);
    console.log('PASS direct document reimport, cancellation, empty file, all three slots and frozen edition');
    await carry.locator('.km-svg-leaf-node[aria-label="alpha"]').dispatchEvent('click');
    const advance = carry.getByRole('button',{name:'推进',exact:true});
    assert.equal(await advance.count(),0);
    await carry.locator('.km-svg-leaf-node[aria-label="alpha--KM3"]').dispatchEvent('click');
    await advance.click();
    const next=carry.getByRole('dialog',{name:'推进实验'});
    assert.equal(await next.getByLabel('实验名称').inputValue(),'');
    assert(await next.getByLabel('实验代码与配置').isChecked());
    assert(await next.getByLabel('Python 环境').isChecked());
    assert(!await next.getByLabel('模型与检查点').isChecked());
    assert(!await next.getByLabel('已有实验输出').isChecked());
    assert.match(await next.getByLabel('推进依据').inputValue(),/上游验证假设/);
    await next.getByLabel('实验名称').fill('stage2');
    await next.getByLabel('实验目的').fill('验证泛化');
    await next.getByLabel('推进依据').fill('检验新条件');
    await next.getByRole('button',{name:'继续'}).click();
    await carry.locator('#confirm [value=ok]').click();
    await carry.locator('.km-inspector[aria-label="实验 stage2 检查器"]').waitFor();
    assert.deepEqual(await carry.evaluate(()=>window.lastPlan),{
      experiment:'alpha--KM3',version:3,target:'stage2',label:'stage2',history:false,references:true,
      purpose:false,models:false,code:true,outputs:false,sources:[],environment:true,
      relation:'progress',hypothesis:'验证泛化',basis:'检验新条件'
    });
    await carry.getByText('检验新条件',{exact:true}).waitFor();
    await carry.getByText(/上游依据已更新/).waitFor();
    await carry.getByRole('button',{name:/新建对话/}).click();
    assert.equal(await prompt.getByLabel('Python 环境').inputValue(),'parent-env');
    assert.equal(await prompt.getByLabel('引用历史对话').count(),0);
    assert.equal(await prompt.getByLabel('引用上游对话').inputValue(),'');
    await prompt.getByLabel('引用上游对话').selectOption('chat-alpha--KM3');
    await prompt.getByRole('button',{name:'取消'}).click();
    await carry.getByRole('button',{name:/上游 · alpha/}).click();
    await carry.getByRole('button',{name:/后续 · stage2/}).click();
    await advance.click();
    await next.getByLabel('实验名称').fill('stage3');
    await next.getByLabel('Python 环境').uncheck();
    await next.getByText('纠正误建的子目录或计划对话').click();
    await next.getByLabel('转移未启动的计划对话').selectOption('chat-stage2');
    await next.getByLabel('提升同名空子目录').check();
    for(const label of ['实验代码与配置','模型与检查点','已有实验输出']) {
      assert(await next.getByLabel(label).isDisabled());
      assert(!await next.getByLabel(label).isChecked());
    }
    await next.getByRole('button',{name:'继续'}).click();
    await carry.locator('#confirm [value=ok]').click();
    await carry.locator('.km-inspector[aria-label="实验 stage3 检查器"]').waitFor();
    const stage3=await carry.evaluate(()=>window.lastPlan);
    assert.equal(await carry.evaluate(()=>window.pendingMove),'chat-stage2');
    assert(stage3.promoteEmpty && !('movePending' in stage3));
    assert(!stage3.environment && !stage3.code && stage3.experiment==='stage2');
    await carry.getByRole('button',{name:/新建对话/}).click();
    assert.equal(await prompt.getByLabel('Python 环境').inputValue(),'system');
    await prompt.getByRole('button',{name:'取消'}).click();
    await carry.locator('.km-svg-leaf-node[aria-label="stage3"]').dispatchEvent('contextmenu',{clientX:120,clientY:180});
    await carry.getByRole('menuitem',{name:'继续推进'}).click();
    await next.getByRole('button',{name:'取消'}).click();
    assert.deepEqual(await carry.evaluate(()=>window.lastPlan),stage3);
    console.log('PASS multistage progression, upstream navigation, stale notice, environment opt-out and private history isolation');
    await carry.close();
    console.log('PASS cross-edition picker, display name, navigation without continuation lines and optional private chat handoff');
    await page.setContent('<!doctype html><script>(' + host + ')()</script>' + panel());
    await page.waitForSelector('.km-svg-leaf-node');
    await page.locator('.km-inline-preview article').first().waitFor();
    assert(!(await page.evaluate(() => calls)).some((v) => v === 'explore_state' || v === 'chat_list'));
    await page.getByRole('button',{name:/新建实验/}).first().click();
    const creation=page.getByRole('dialog',{name:'新建实验'});
    await creation.getByLabel('实验名',{exact:true}).fill('model.v2');
    assert.equal(await creation.locator('select,[aria-label="首个对话注释"]').count(),0);
    await creation.getByRole('button',{name:'取消'}).click();
    await page.locator('.km-svg-scroll').dispatchEvent('wheel', { deltaY: -100, clientX: 450, clientY: 300 });
    const zoom = () => page.locator('.km-svg-scroll').evaluate((n) => n.style.getPropertyValue('--zoom'));
    const first = await zoom();
    assert(+first > 1);
    await page.locator('.km-svg-leaf-node[aria-label="alpha"]').dispatchEvent('click');
    assert.equal(await page.locator('.km-context,.km-knowledge,.km-abstract,.source-toggle').count(),0);
    assert.equal(await page.locator('.km-inclusion input').count(),1);
    await page.getByRole('checkbox',{name:'加入上下文',exact:true}).waitFor();
    assert.equal(await page.locator('.km-tree-divider').getAttribute('aria-valuenow'),'69');
    assert.equal(await page.locator('.km-svg-spine-node .km-leaf-chat text').textContent(),'test');
    assert.equal(await page.locator('.km-flow').first().evaluate(el=>getComputedStyle(el).animationIterationCount),'infinite');
    await page.locator('.km-chip-open').first().click();
    const snippet=page.locator('.km-inspector .km-inline-preview');
    await snippet.locator('table').waitFor();
    assert.equal(await snippet.locator('tbody tr').count(),2);
    const collapse = page.getByRole('button',{name:'收起预览',exact:true});
    await collapse.click();
    assert.equal(await collapse.count(),0);
    assert.equal(await page.locator('.km-chip-open:focus').count(),1);
    console.log('PASS single context control, continuous projection animation and evidence preview');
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
    assert.equal(await inspector.locator('.km-evidence-picker,.km-chip-remove').count(),0);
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
    await inspector.getByRole('button',{name:'在同步页筛选成果'}).click();
    await page.locator('.sync-tree .browser-item[title="alpha/memo.md"]').waitFor();
    const search = page.getByRole('searchbox',{name:'搜索文件名或实验代号'});
    await search.fill('table.csv');
    await page.locator('.sync-tree .browser-item[title="alpha/memo.md"]').waitFor({state:'hidden'});
    await page.locator('.sync-tree .browser-item[title="alpha/table.csv"]').waitFor();
    await page.locator('.km-pin-evidence.is-bound').first().waitFor({state:'attached'});
    await search.clear();
    await page.getByRole('button',{name:'成果范围'}).click();
    await page.getByRole('menuitem',{name:'按路径管理关键证据'}).click();
    const evidenceDialog=page.getByRole('dialog',{name:'管理关键证据'});
    assert.equal(await evidenceDialog.locator('textarea').inputValue(),'outputs/alpha/table.csv');
    await evidenceDialog.getByRole('button',{name:'取消'}).click();
    assert.equal(await page.evaluate(()=>calls.includes('explore_leaf_save')),false);
    const pinMemo = page.locator('.sync-tree .native-row:has([title="alpha/memo.md"]) .km-pin-evidence');
    await pinMemo.click();
    await page.locator('nav [data-page="Explore"]').click();
    const chips = inspector.getByRole('group',{name:'已绑定的关键证据'});
    const memo = chips.getByRole('button',{name:'memo.md',exact:true});
    assert.deepEqual(await chips.locator('button span').allTextContents(), ['table.csv','memo.md']);
    await memo.click();
    await inspector.locator('.km-inline-preview h1').filter({hasText:'Revision'}).waitFor();
    assert.equal(await memo.getAttribute('aria-expanded'),'true');
    assert.equal(await inspector.getByText('memo.md',{exact:true}).count(),1);
    assert.equal(await collapse.textContent(),'');
    assert.equal(await collapse.locator('svg').count(),1);
    const row = inspector.locator('.km-evidence-row');
    const [tagBox, controlBox, rowBox] = await Promise.all([memo.boundingBox(),collapse.boundingBox(),row.boundingBox()]);
    assert(controlBox.x > tagBox.x + tagBox.width && Math.abs(tagBox.y - controlBox.y) < 3);
    assert(Math.abs(rowBox.x + rowBox.width - controlBox.x - controlBox.width) < 2);
    assert.equal(await row.evaluate(el=>el.nextElementSibling.classList.contains('km-inline-preview')),true);
    if (process.env.KM_TEST_SHOTS) await page.screenshot({clip:await inspector.boundingBox(),path:join(process.env.KM_TEST_SHOTS,'evidence.png'),animations:'disabled'});
    await chips.getByRole('button',{name:'table.csv'}).click();
    await inspector.locator('.km-inline-preview table').waitFor();
    assert.equal(await memo.getAttribute('aria-expanded'),'false');
    await chips.getByRole('button',{name:'table.csv'}).click();
    assert.equal(await inspector.locator('.km-inline-preview table').count(),0);
    await memo.click();
    await inspector.getByRole('button',{name:'在同步页筛选成果'}).click();
    await pinMemo.click();
    await page.locator('nav [data-page="Explore"]').click();
    assert.equal(await memo.count(),0);
    assert.equal(await collapse.count(),0);
    assert.equal(await page.evaluate(()=>calls.filter(c=>c==='explore_leaf_save').length),2);
    console.log('PASS Sync bind/unbind updates Explore, switchable evidence chips and stale preview cleanup');
    await page.locator('.km-svg-spine-node').first().dispatchEvent('click');
    const attachments = inspector.getByRole('combobox',{name:'选择主线附件'});
    await attachments.selectOption('attachments/appendix_a.md');
    await inspector.getByText('Appendix A',{exact:true}).waitFor();
    await attachments.selectOption('attachments/appendix_b.md');
    await inspector.getByText('Appendix B',{exact:true}).waitFor();
    assert.equal(await inspector.getByText('Appendix A',{exact:true}).count(),0);
    if (process.env.KM_TEST_SHOTS) await page.screenshot({clip:await inspector.boundingBox(),path:join(process.env.KM_TEST_SHOTS,'attachments.png'),animations:'disabled'});
    const confirmAttachment = () => page.locator('#confirm [value=ok]').click();
    const uploadAttachment = async (button, name, body) => {
      const chooser = page.waitForEvent('filechooser');
      await button.click();
      await (await chooser).setFiles({name, mimeType:'text/markdown', buffer:Buffer.from('# '+body)});
      await confirmAttachment();
      await inspector.getByText(body,{exact:true}).waitFor();
    };
    const manage = async name => {
      await inspector.getByRole('button',{name:'管理附件'}).click();
      return inspector.getByRole('menuitem',{name});
    };
    await uploadAttachment(inspector.getByRole('button',{name:'添加主线附件'}),'new.md','Added');
    await uploadAttachment(await manage('替换附件'),'other.md','Replaced');
    assert.equal(await attachments.inputValue(),'attachments/new.md');
    await (await manage('重命名附件')).click();
    await inspector.getByLabel('新附件名').fill('paper.md');
    await inspector.getByRole('button',{name:'重命名',exact:true}).click();
    await confirmAttachment();
    await page.waitForFunction(()=>document.querySelector('[aria-label="选择主线附件"]').value==='attachments/paper.md');
    await (await manage('删除附件')).click();
    await page.locator('#confirm [value=cancel]').click();
    assert.equal(await attachments.inputValue(),'attachments/paper.md');
    await (await manage('删除附件')).click();
    await confirmAttachment();
    await page.waitForFunction(()=>document.querySelector('[aria-label="选择主线附件"]').options.length===3);
    assert.equal(await attachments.inputValue(),'');
    console.log('PASS attachment picker, replace preview, rename, cancel and delete');
    await inspector.getByRole('button',{name:'演进',exact:true}).click();
    const evolution = page.getByRole('dialog',{name:'发布主线 2'});
    const appendixA = evolution.getByRole('checkbox',{name:'appendix_a.md'});
    assert(await appendixA.isChecked());
    await appendixA.uncheck();
    assert(!(await appendixA.isChecked()) && await evolution.getByRole('checkbox',{name:'appendix_b.md'}).isChecked());
    const alpha = evolution.getByRole('checkbox',{name:'alpha',exact:true}).last();
    assert(!await alpha.isChecked());
    await alpha.check();
    await evolution.getByText('alpha · 延续范围').click();
    assert(await evolution.getByLabel('实验目的').isChecked());
    assert(!await evolution.getByLabel('已有实验输出').isChecked());
    await evolution.getByRole('button',{name:'取消'}).click();
    console.log('PASS inherited attachment defaults and individual opt-out');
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
    console.log('PASS Explore attachment switching, Sync evidence filter, scoped citation and cancel');
    await page.locator('.km-svg-leaf-node').last().dispatchEvent('click');
    await page.getByText('添加实验目的', { exact: false }).first().click();
    await page.locator('.km-inspector-pane textarea').fill('draft');
    const tab = async (name) => page.locator('nav [data-page="' + name + '"]').click();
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
    await page.getByRole('cell',{name:'sweep.py',exact:true}).waitFor();
    await page.locator('.cpu-row').getByText('CPU',{exact:true}).waitFor();
    const metric = name => page.locator('.gpu-jobs td[data-column="'+name+'"]').textContent();
    const split = page.getByRole('separator',{name:'调整上下终端高度'});
    async function checkSplit(percent) {
      assert.equal(await split.getAttribute('aria-valuenow'),String(percent));
      const heights = await page.locator('.terminal-pane').evaluateAll(panes=>panes.map(p=>p.getBoundingClientRect().height));
      assert(Math.abs(heights[0]/(heights[0]+heights[1])*100-percent)<0.3);
    }
    await checkSplit(50);
    const divider = await split.boundingBox();
    await page.mouse.move(divider.x + 10, divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x + 10, divider.y + 85);
    await page.mouse.up();
    assert(Number(await split.getAttribute('aria-valuenow')) > 55);
    await split.dblclick();
    await checkSplit(50);
    await split.press('ArrowDown');
    await checkSplit(54);
    await page.locator('.device-head button[aria-label="放大"]').click();
    await page.locator('.device-head button[aria-label="恢复"]').click();
    await checkSplit(54);
    await split.dblclick();
    await checkSplit(50);
    assert.equal(await metric('GPU'),'0, 1');
    assert.equal(await metric('GPU%'),'0%, —');
    assert.equal(await metric('VRAM'),'320 MiB, —');
    assert(!/整卡|计算资源|COMMAND|300 W/.test(await page.locator('.gpu-screen').innerText()));
    await page.locator('button.gpu-row').last().click();
    assert.equal(await metric('GPU'),'1');
    assert.equal(await metric('GPU%'),'—');
    assert.equal(await metric('VRAM'),'—');
    await page.locator('button.gpu-row').last().click();
    assert.match(await page.locator('.cpu-row').innerText(),/8.00 \/ 32.00 GiB/);
    assert.match(await page.locator('.cpu-row').innerText(),/13%/);
    const cmd=page.locator('.gpu-jobs button.command').first();
    assert.equal(await cmd.textContent(),'sweep.py');
    assert.equal(await page.locator('.command-block').count(),0);
    await cmd.click();
    assert.equal(await cmd.getAttribute('aria-expanded'),'true');
    const full="python3 -u 'work dir/sweep.py' --seed 17 --labels "+'long-arg-'.repeat(65)+'last';
    assert.equal(await page.locator('.command-block code').textContent(),full);
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{
      configurable:true,value:{writeText:async text=>{window.commandCopy=text}}
    }));
    await page.getByRole('button',{name:'复制命令',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.commandCopy),full);
    await page.evaluate(()=>{delete navigator.clipboard;delete window.commandCopy});
    assert(await page.locator('.command-block code').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await cmd.click();
    assert.equal(await cmd.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>{
      const job={user:'demo',cpu:6.6,mem:5.3,time:'02:41',script:'python',command:'python -c spawn_main',devices:[0,1]};
      const task={pid:40,started:880,script:'train.py',command:'python -u src/train.py --seed 7'};
      window.testJobs=[{...job,pid:51,task},{...job,pid:52,task},
        {...job,pid:60,script:'evaluate.py',command:'python evaluate.py --fold 1',devices:[1],gpuUsage:{1:{usedMiB:2048,utilization:35}}}];
    });
    const group=page.locator('.task-group button');
    await group.waitFor();
    assert.equal(await group.textContent(),'train.py');
    assert.equal(await page.locator('.child:visible').count(),0);
    await group.click();
    assert.equal(await page.locator('.child:visible').count(),2);
    await cmd.click();
    await page.waitForFunction(()=>document.querySelectorAll('.command-block').length===2);
    await page.evaluate(()=>{window.testJobs[0].cpu=22.8});
    await page.waitForFunction(()=>document.querySelector('tr[data-pid="51"] td[data-column="CPU%"]').textContent==='22.8');
    assert.equal(await cmd.getAttribute('aria-expanded'),'true');
    assert.equal(await group.getAttribute('aria-expanded'),'true');
    await cmd.click();
    await page.setViewportSize({width:1300,height:705});
    await page.mouse.move(10,10);
    await shot('monitor-expanded');
    await group.click();
    await page.mouse.move(10,10);
    await shot('monitor-group');
    await page.evaluate(()=>window.testJobs.pop());
    await page.locator('.gpu-jobs thead').waitFor({state:'hidden'});
    assert(await group.isVisible());
    await group.click();
    assert(await page.locator('.gpu-jobs thead').isVisible());
    await group.click();
    await page.setViewportSize({width:400,height:705});
    await checkSplit(50);
    assert(await page.locator('.gpu-screen').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot('monitor-narrow');
    await page.setViewportSize({width:1300,height:820});
    await page.evaluate(()=>{
      window.testJobs=Array.from({length:14},(_,i)=>({...window.testJobs[0],task:null,pid:101+i}));
    });
    await page.locator('tr[data-pid="114"]').waitFor();
    const jobs=page.locator('.gpu-jobs');
    assert(await jobs.evaluate(el=>el.scrollHeight>el.clientHeight && el.clientHeight<=210));
    await jobs.evaluate(el=>el.scrollTop=90);
    await page.evaluate(()=>window.testJobs[0].cpu=33.3);
    await page.waitForFunction(()=>document.querySelector('tr[data-pid="101"] td[data-column="CPU%"]').textContent==='33.3');
    assert.equal(await jobs.evaluate(el=>el.scrollTop),90);
    await page.evaluate(()=>{window.testJobs=[]});
    await jobs.waitFor({state:'hidden'});
    await checkSplit(50);
    await page.evaluate(()=>{delete window.testJobs});
    await cmd.waitFor();
    await checkSplit(50);
    await page.setViewportSize({width:1536,height:1000});
    await page.locator('.terminal-host .xterm-rows').filter({hasText:'epoch 12'}).waitFor();
    assert.equal(await page.locator('.tmux-label,.task-log,.log-toggle').count(),0);
    assert.equal(await page.getByRole('combobox',{name:'任务窗格'}).count(),0);
    const log = [
      '=== PHASE 1 · Extract features and evaluate ===',
      '[M0 Anchor] Verified baseline on 768 samples',
      '[M3] Loading weights from /data/models/research/checkpoints/run-2026-12-22/snapshots/9e14a7085d2d34c26f1d/model.safetensors on cuda:0',
      '[M3] Ready on cuda:0 in 12.8s',
      'Extract: 100%|████████████████████████████████| 171/171 [01:33<00:00, 1.83it/s]',
      '[M3] Saved features.npz in 110.7s',
      '',
      '=== PHASE 2 · Validation ===',
      'WARNING: one optional parameter was ignored',
      '[M3] 验证集评估 · batch 28/50',
      'Evaluate:  56%|██████████████████              | 28/50 [00:24<00:19, 1.14it/s]',
      '\x1b[32mConfigured ANSI\x1b[0m',
    ].join('\n');
    await page.evaluate(text=>{
      window.testTerminal={cols:80,rows:24,reflow:true,text};
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>window.copiedLog=v}});
    },log);
    const logRows = page.locator('.terminal-host .xterm-rows > div');
    await logRows.filter({hasText:'Configured ANSI'}).waitFor();
    const logScreen=page.locator('.terminal-screen:not(.gpu-screen)');
    async function checkLog(wide) {
      await page.waitForFunction(wide=>{
        const screen=document.querySelector('.terminal-screen:not(.gpu-screen)');
        const grid=screen.querySelector('.xterm-screen');
        return (wide?grid.clientWidth>1200:grid.clientWidth<600) && grid.clientWidth>screen.clientWidth-34 &&
          screen.scrollWidth<=screen.clientWidth && grid.textContent.includes('Configured ANSI');
      },wide);
      assert.equal((await logRows.allTextContents()).join('').replace(/\s/g,''),log.replace(/\x1b\[\d+m|\s/g,''));
    }
    await checkLog(true);
    assert.equal(await logRows.count(),log.split('\n').length);
    assert(await logRows.filter({hasText:'Verified'}).locator('span').count()>=2);
    const summary = page.locator('.km-run-summary');
    assert.match(await page.locator('.km-run-time').innerText(),/Beijing time .*UTC\+8/);
    assert.equal(await summary.locator('.km-run-percent').innerText(),'56%');
    assert.equal(await summary.locator('.km-run-count').innerText(),'28 / 50 it');
    assert.match(await summary.locator('.km-run-remaining').innerText(),/left in stage/);
    assert.match(await summary.locator('.km-run-elapsed').innerText(),/Stage 00:00:2[4-9]/);
    await shot('terminal-wide');
    await page.setViewportSize({width:554,height:920});
    await checkLog(false);
    assert(await logRows.count()>log.split('\n').length);
    await page.getByRole('region',{name:'终端',exact:true}).locator('.copy-action').click();
    assert.equal(await page.evaluate(()=>window.copiedLog),log.replace(/\x1b\[\d+m/g,''));
    await page.setViewportSize({width:1536,height:1000});
    await checkLog(true);
    await page.evaluate(()=>window.testTerminal.text='log line\n'.repeat(80)+'tail one');
    await logRows.filter({hasText:'tail one'}).waitFor();
    assert(await logScreen.evaluate(el=>el.scrollTop>0));
    await logScreen.evaluate(el=>el.scrollTop=100);
    await page.evaluate(()=>window.testTerminal.text+='\ntail two');
    await logRows.filter({hasText:'tail two'}).waitFor();
    assert.equal(await logScreen.evaluate(el=>el.scrollTop),100);
    await page.evaluate(()=>{
      const old='first command\n'+'old line\n'.repeat(80);
      const recent='second command\n'+'log line\n'.repeat(730)+'\x1b[32m检查完成\x1b[0m\r\nprogress 10%\r';
      window.stream={id:'j1',offline:false,requests:[],more:'',interactive:false,closed:false};
      window.journalFixture=args=>{
        const {experiment}=args, s=window.stream;
        s.requests.push(args);
        if(s.offline) return {connected:false,experiments:['alpha','beta'],experiment};
        const all=old+recent+s.more;
        const bytes=new TextEncoder().encode(all);
        const total=bytes.length;
        const reset=args.journal!==s.id;
        const start=reset ? old.length : args.before!=null ? 0 : args.offset;
        const end=reset ? total : args.before ?? total;
        return {experiments:['alpha','beta'],experiment,connected:true,selected:s.closed?'':experiment,
          running:!s.closed,frames:s.closed?[]:[{cols:80,rows:24,text:'fixed screen',reflow:!s.interactive}],
          journal:{step:s.step,id:s.id,start,end,total,reset,text:new TextDecoder().decode(bytes.slice(start,end))}};
      };
    });
    const journal=page.locator('.terminal-journal');
    await journal.filter({hasText:'检查完成'}).waitFor();
    assert(!(await journal.textContent()).includes('first command'));
    assert((await journal.textContent()).includes('second command'));
    assert(await logScreen.evaluate(el=>el.scrollTop>1000));
    await logScreen.evaluate(el=>el.scrollTop=0);
    await journal.filter({hasText:'first command'}).waitFor();
    const anchor=await logScreen.evaluate(el=>el.scrollTop);
    assert(anchor>800);
    assert.equal(await summary.locator('.km-run-percent').textContent(),'');
    await page.evaluate(()=>{
      stream.step={id:'run-1',label:'Step 5.2 · Benchmark all layers',elapsed:32,
        sample:{seq:1,done:52,total:80,unit:'cases',current:'Layer 7 / 10 · M5',rate:1.63,eta:17}};
    });
    await summary.getByText('65%',{exact:true}).waitFor();
    assert.equal(await logScreen.evaluate(el=>el.scrollTop),anchor);
    assert.match(await summary.innerText(),/52 \/ 80 cases/);
    assert.match(await summary.innerText(),/1\.63 cases\/s/);
    assert.match(await summary.innerText(),/ETA \d\d:/);
    assert.match(await summary.locator('.km-run-remaining').innerText(),/left in step/);
    await shot('progress');
    await page.evaluate(()=>Object.assign(stream.step.sample,{seq:2,age:94}));
    await summary.getByText(/No update for/).waitFor();
    assert.equal(await summary.locator('.km-run-eta').textContent(),'');
    await page.evaluate(()=>Object.assign(stream.step.sample,{seq:3,age:0,done:80}));
    await summary.getByText('Finalizing').waitFor();
    await page.evaluate(()=>{stream.step={id:'run-2',label:'Scan files',elapsed:8,
      sample:{seq:1,done:17,unit:'files',rate:2}};});
    await summary.getByText('17 files').waitFor();
    assert.equal(await summary.locator('.km-run-percent').textContent(),'');
    assert.equal(await summary.locator('.km-run-remaining').innerText(),'ETA unavailable');
    await page.evaluate(()=>window.stream.more='progress 100%\r\n<script>untrusted</script>\n');
    await journal.filter({hasText:'progress 100%'}).waitFor();
    assert.equal(await journal.locator('script').count(),0);
    assert(!(await journal.textContent()).includes('progress 10%'));
    assert.equal(await logScreen.evaluate(el=>el.scrollTop),anchor);
    await page.getByRole('region',{name:'终端',exact:true}).locator('.copy-action').click();
    assert.equal(await page.evaluate(()=>window.copiedLog),await journal.textContent());
    await logScreen.evaluate(el=>el.scrollTop=el.scrollHeight);
    await page.evaluate(()=>{stream.requests=[];stream.offline=true;});
    await page.waitForFunction(()=>stream.requests.length);
    await summary.getByText('Reconnecting').waitFor();
    await page.evaluate(()=>{
      stream.more+='reconnected\n── 16:02:03 UTC  Check inputs ──\n── 失败或中断 · exit 1 · 8.0s ──\n';
      Object.assign(stream.step,{exit:1,error:'TypeError: bad value'});
      stream.closed=true;stream.offline=false;
    });
    await journal.filter({hasText:'reconnected'}).waitFor();
    assert(await page.evaluate(()=>stream.requests.every(req=>req.journal==='j1' && req.offset>0)));
    assert.equal((await journal.textContent()).split('second command').length,2);
    assert(await logScreen.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<5));
    assert.match(await journal.textContent(),/\+1d 00:02:03 UTC\+8  Check inputs/);
    assert.match(await journal.textContent(),/Failed or interrupted · exit 1/);
    assert.match(await summary.innerText(),/TypeError: bad value/);
    assert.equal(await summary.locator('.km-run-remaining').innerText(),'exit 1');
    await page.evaluate(()=>{stream.id='j2';stream.more='rotated';stream.step={id:'run-3',label:'Retry',elapsed:.01,exit:0};});
    await summary.getByText('Step complete').waitFor();
    assert(!(await summary.innerText()).includes('TypeError'));
    console.log('PASS Beijing time, tqdm, independent progress, stale ETA, finalizing, retry and failure');
    await journal.filter({hasText:'rotated'}).waitFor();
    assert(!(await journal.textContent()).includes('first command'));
    await page.evaluate(()=>{stream.closed=false;stream.interactive=true;delete stream.step;});
    await logRows.filter({hasText:'fixed screen'}).waitFor();
    assert(!await journal.isVisible());
    console.log('PASS byte cursor, earlier pages, scroll anchoring, progress redraw, reconnect, closed pane, reset and interactive grid');
    await page.evaluate(()=>{delete window.journalFixture; delete window.testTerminal; delete navigator.clipboard});
    console.log('PASS adaptive logs, wide characters, original copy, scroll retention and return to fixed grid');
    await page.evaluate(()=>{window.finished=true});
    await page.locator('.xterm-rows').filter({hasText:'Pane is dead'}).waitFor();
    assert.equal(await page.locator('.terminal-host .xterm-rows > div').count(),2);
    await shot('monitor-fixture');
    console.log('PASS compact hardware, scoped GPU counters, verified task grouping, resizable 50/50 split and one experiment terminal');
    await tab('Settings');
    await page.getByRole('button',{name:'打开操作手册'}).click();
    await page.waitForFunction(()=>window.manualLaunch && !document.querySelector('main').inert);
    assert.deepEqual(await page.evaluate(()=>Object.keys(window.manualLaunch).sort()),['panelModule','panelSession']);
    console.log('PASS Settings opens the local manual without workspace arguments');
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
    assert.equal(await active.locator('.source-toggle').count(),0);
    assert(await active.locator('article').first().evaluate(el=>el.clientWidth>=el.parentElement.clientWidth-40));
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
    assert.equal(await child.locator('.source-toggle').count(),0);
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
    await lastPanel.locator('.gpu-jobs .command').waitFor();
    assert.equal(await lastPanel.locator('.terminal-split').getAttribute('aria-valuenow'),'50');
    assert.equal(await lastPanel.locator('.gpu-jobs td[data-column="GPU%"]').textContent(),'0%, —');
    await lastPanel.locator('.gpu-jobs .command').click();
    assert.equal(await lastPanel.locator('.command-block code').textContent(),full);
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
