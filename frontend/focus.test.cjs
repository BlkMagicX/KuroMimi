const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage({ deviceScaleFactor: process.env.KM_TEST_SHOTS ? 1.5 : 1, viewport: { width: 1680, height: 940 } });
    p.setDefaultTimeout(2400);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const ui = path.resolve(__dirname, '../plugins/kuromimi/ui');
    await p.setContent('<!doctype html><main class="exploring"><section id="content"></section></main>');
    await p.addStyleTag({ path: ui + '/panel.css' });
    await p.addStyleTag({ path: ui + '/workbench.css' });
    await p.addScriptTag({ path: ui + '/workbench.js' });
    await p.evaluate(() => {
      const data = {
        versions: [
          { version: 1, summary: 'Question', attachments: [], experiments: ['a', 'b', 'p'], baseline: true },
        ],
        experiments: ['a', 'b', 'p'],
        leaves: {
          a: {
            verdict: 'support',
            included: true,
            evidence: ['outputs/a/sub/plot.png', 'outputs/a/table.csv'],
            modified: 2,
          },
          b: { verdict: 'active', evidence: ['outputs/b/note.md'] },
          p: { verdict: 'pruned' },
        },
        conclusions: { a: 'Found' },
        goal: 'Goal',
        revision: 'r',
        role: 'full',
        allowed: true,
        isAdmin: true,
      };
      const state = { id: 't', sync: {}, versions: data.versions };
      window.calls = [];
      window.opens = [];
      const bridge = new Proxy(
        {
          getState: () => state,
          guard: (fn) => fn(),
          openChat: (c) => window.opens.push(c.binding),
          call: async (name) => {
            calls.push(name);
            return {};
          },
          mountInlinePreview: (el, v, path) => {
            el.innerText = 'Preview ' + path;
            return () => {};
          },
          subexperiments: () => [],
        },
        { get: (obj, k) => obj[k] || (() => {}) },
      );
      const refs = [{ source: 'f:outputs/a/sub/plot.png', kind: 'manual' }];
      const chats = [
        {
          experiment: 'b',
          binding: 'one',
          note: 'Math',
          agents: { codex: { current: refs, latest: refs.slice(0,0) }, antigravity: { current: [], latest: [] } },
        },
        { experiment: 'b', binding: 'two', note: 'Old' },
      ];
      window.fixture = {bridge,data};
      KuroMimiWorkbench.mountExploreWorkbench({
        bridge,
        container: document.querySelector('#content'),
        data,
        chats,
        pins: { chat: [], experiment: [] },
        running: [],
      });
    });
    const count = (s) => p.locator(s).count();
    const click = async (s) => p.locator(s).first().dispatchEvent('click');
    assert.equal(await count('.km-flow'), 0);
    assert.equal(await count('.km-file'), 0);
    await click('.km-node-meta[role=button]');
    assert.equal(await count('.km-file'), 2);
    await p.locator('.km-node-meta[role=button]').nth(1).dispatchEvent('click');
    assert.equal(await count('.km-file'), 3);
    await click('[aria-label="outputs/a/sub/plot.png"]');
    assert.match(await p.locator('.km-inspector-pane').innerText(), /Preview outputs\/a\/sub\/plot.png/);
    await click('.km-node-meta[role=button]');
    await p.waitForFunction(()=>document.querySelectorAll('.km-file').length===1);
    await p.locator('.km-svg-leaf-node').filter({ hasText: '探索中' }).dispatchEvent('click');
    await p.locator('.km-svg-scroll').dispatchEvent('wheel', { deltaY: -100, clientX: 450, clientY: 300 });
    const pose = () => p.locator('.km-svg-scroll').getAttribute('style');
    const before = await pose();
    await p.evaluate(() => {
      window.calls = [];
    });
    await click('.km-chat-jump');
    assert.equal(await count('.km-file'), 3);
    assert.ok(await count('.km-manual'));
    assert.equal(await count('.km-peer-flow.km-manual[data-source="a"]'), 1);
    assert.equal(await count('.km-context,.km-delivery'),0);
    await p.locator('.km-agent-ref').first().dispatchEvent('click');
    assert.equal(await count('.km-peer-flow.km-manual[data-source="a"]'), 1);
    await p.locator('.km-agent-ref').nth(1).dispatchEvent('click');
    assert.equal(await count('.km-flow'), 0);
    await p.locator('.km-chat-jump').nth(1).dispatchEvent('click');
    assert.equal(await count('.km-flow'), 0);
    assert.equal(await count('.km-file'), 1);
    assert.equal(await pose(), before);
    assert.deepEqual(await p.evaluate(() => [window.calls, window.opens]), [[], []]);
    await p.locator('.km-chat-jump').nth(1).dispatchEvent('dblclick');
    assert.deepEqual(await p.evaluate(() => window.opens), ['two']);
    await p.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await click('.km-chat-jump');
    assert.equal(
      await p
        .locator('.km-flow')
        .first()
        .evaluate((e) => getComputedStyle(e).animationName),
      'none',
    );
    // Trigger real pointer events on a crowded edition, including a long label.
    await p.setViewportSize({width:1900,height:1120});
    await p.emulateMedia({reducedMotion:'no-preference',colorScheme:'light'});
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {data,bridge} = window.fixture;
      delete bridge.getState().exploreTab;
      data.contextSchema = 2;
      data.experiments = ['a','b','c','d','e','f'];
      data.versions[0].experiments = data.experiments;
      for (const [i,key] of data.experiments.entries()) {
        data.leaves[key] = {verdict:'support', included:true, evidence:Array.from({length: i===0? 8 : 3},
          (_,n)=> 'outputs/'+key+'/long-evidence-file-name-'+n+'.md')};
        data.conclusions[key] = '实验结果 '+key;
      }
      const receipts = data.experiments.filter(n=>n!=='c').map(n=>({source:'e:'+n,kind:'agent'}));
      const chats = [{experiment:'c',binding:'read',note:'按需阅读',
        agents:{codex:{current:receipts,latest:receipts}}}];
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),data,
        chats,pins:{chat:[],experiment:[]},running:[]});
    });
    const toggles = p.locator('.km-node-meta[role=button]');
    await p.locator('.km-svg-leaf-node .km-leaf-title').nth(2).click();
    assert.equal(await count('.km-peer-flow'),5);
    assert.equal(await count('.km-peer-flow.km-manual,.km-svg-branch.is-highlighted'),0);
    assert.match(await p.locator('.km-svg-leaf-node[data-experiment="a"] title').first().textContent(),/可按需查阅/);
    assert.equal(await count('.km-svg-branch.km-flow[data-stage="c"]'),1);
    assert.notEqual(await p.locator('.km-svg-branch.km-flow[data-stage="c"]')
      .evaluate(edge=>getComputedStyle(edge).strokeDasharray),'none');
    await click('.km-chat-jump');
    await p.locator('.km-peer-flow').first().waitFor({state:'attached'});
    const sources = () => p.locator('.km-peer-flow').evaluateAll(edges=>edges.map(e=>e.dataset.source).sort());
    const expected = ['a','b','d','e','f'];
    assert.deepEqual(await sources(), expected);
    const selectedCenter = () => p.locator('.km-svg-leaf-node.is-selected > rect.km-node-card')
      .evaluate(el=>{ const r=el.getBoundingClientRect(); return r.top + r.height/2; });
    const anchor = await selectedCenter();
    for (const i of [0,1,2]) {
      await toggles.nth(i).click();
      assert.deepEqual(await sources(), expected);
      assert(Math.abs(await selectedCenter()-anchor)<1, 'expanding another row moved the selected experiment');
    }
    assert.equal(await count('.km-file'),14);
    const check = await p.evaluate(() => {
      const links = [...document.querySelectorAll('.km-file>path')];
      const points = links.map(l=>l.getPointAtLength(0));
      const cards = [...document.querySelectorAll('.km-file rect')].map(el=>el.getBoundingClientRect());
      const svg = document.querySelector('.km-tree-svg').getBoundingClientRect();
      return {
        ports: new Set(points.map(p=>p.x+','+p.y)).size,
        separated: cards.every((c,i)=>c.top>=svg.top && c.bottom<=svg.bottom && (!i||c.top>cards[i-1].bottom)),
        flows: document.querySelectorAll('.km-flow').length,
      };
    });
    assert.equal(check.ports,14);
    assert(check.separated);
    assert(check.flows>0);
    const dash = () => p.locator('.km-peer-flow').first().evaluate(n=>getComputedStyle(n).strokeDashoffset);
    await p.waitForTimeout(5250);
    const point = await p.locator('.km-peer-flow').first().evaluate(n=>{
      const s=getComputedStyle(n);
      return [s.strokeLinecap,s.strokeDasharray,parseFloat(s.strokeWidth)];
    });
    assert.deepEqual(point,['round','0px, 6px',2]);
    const offset = await dash();
    await p.waitForTimeout(220);
    assert.notEqual(await dash(),offset);
    if (process.env.KM_TEST_SHOTS) await p.screenshot({path:path.join(process.env.KM_TEST_SHOTS,'tree.png')});
    await p.locator('.km-file [role=treeitem]').first().click();
    assert.match(await p.locator('.km-inspector-pane').innerText(),/long-evidence-file-name-0/);
    await toggles.first().click();
    await p.waitForFunction(()=>document.querySelectorAll('.km-file').length===6);
    console.log('PASS dense tree: separate routes, continuous animation beyond 5 seconds, file click, collapse');
    // Opening a leaf's evidence must not move peer context onto the spine.
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {data,bridge}=window.fixture;
      delete bridge.getState().exploreTab;
      // Legacy clients still receive peer summaries automatically.
      delete data.contextSchema;
      data.experiments=['lean4_operator_transfer_proof','osft_trace','h_evolution','seqft_order1','seqlora_trace'];
      data.versions[0].experiments=data.experiments;
      data.conclusions={};
      for (const [i,key] of data.experiments.entries()) {
        const files = i===2 ? ['h_evolution_report.md','motion-stage-3d.html','representation_dynamics.md']
          : i>2 ? ['result.md'] : [];
        data.leaves[key]={verdict:i>2?'support':'active',included:i>2,modified:10-i,
          evidence:files.map(name=>'outputs/'+key+'/'+name)};
        if (i>2) data.conclusions[key]='Result';
      }
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),data,
        chats:[],pins:{chat:[],experiment:[]},running:[]});
    });
    const target = p.locator('.km-svg-leaf-node[aria-label="h_evolution"]');
    const peers = ['seqft_order1','seqlora_trace'];
    await target.locator('.km-leaf-title').first().click();
    assert.deepEqual(await sources(), peers);
    await target.locator('.km-node-meta').click();
    assert.deepEqual(await sources(), peers);
    assert.equal(await count('.km-file'),3);
    await p.waitForTimeout(400);
    const clearance = await p.evaluate(() => {
      const sample = selector => [...document.querySelectorAll(selector)].flatMap(line =>
        Array.from({length:101}, (_,i)=>line.getPointAtLength(line.getTotalLength()*i/100)));
      const files = sample('.km-file>path');
      const arcs = sample('.km-peer-flow');
      const gap = (left,right) => Math.min(...left.map(a =>
        Math.min(...right.map(b=>Math.hypot(a.x-b.x,a.y-b.y)))));
      return { files:gap(arcs,files), peers:gap(arcs.slice(0,101),arcs.slice(101)) };
    });
    assert(clearance.files >= 5, 'file clearance '+clearance.files);
    assert(clearance.peers >= 7, 'peer clearance '+clearance.peers);
    if (process.env.KM_TEST_SHOTS) {
      const clip = await p.locator('.km-svg-leaf-node, .km-file, .km-svg-goal, .km-svg-spine-node').evaluateAll(nodes=>{
        const boxes = nodes.map(n=>n.getBoundingClientRect());
        const x = Math.max(0,Math.min(...boxes.map(b=>b.left))-30);
        const y = Math.max(0,Math.min(...boxes.map(b=>b.top))-20);
        return {x,y,width:Math.max(...boxes.map(b=>b.right))-x+20,height:Math.max(...boxes.map(b=>b.bottom))-y+24};
      });
      await p.screenshot({clip,path:path.join(process.env.KM_TEST_SHOTS,'expanded.png')});
    }
    await target.locator('.km-node-meta').click();
    await p.waitForFunction(()=>!document.querySelector('.km-file'));
    assert.deepEqual(await sources(), peers);
    console.log('PASS direct peer arcs before, during and after expansion, clearance',clearance);
    // Full expansion from the design, plus its mirror on the next edition.
    await p.setViewportSize({width:2600,height:1240});
    const mountFull = async (version=1, shared=false) => p.evaluate(({version,shared})=>{
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {data,bridge}=window.fixture;
      delete bridge.getState().exploreTab;
      bridge.getState().shared=shared;
      const pruned=['analysis-prerequisites','compare_alphasteer','explore-F','explore-f4','analysis-condition'];
      const experiments=[...data.experiments, ...pruned];
      const leaves={...data.leaves};
      pruned.forEach((name,i)=>{leaves[name]={verdict:'pruned',modified:5-i};});
      for (const name of ['seqft_order1','seqlora_trace']) {
        leaves[name]={...leaves[name], evidence:['outputs/'+name+'/'+name+'_report.md']};
      }
      const versions=Array.from({length:version},(_,i)=>({
        version:i+1,summary:'',attachments:[],experiments:i+1===version?experiments:[],
      }));
      const chat=(experiment,note,activityRank,edition=version,state='ready')=>({
        experiment,note,activityRank,binding:'binding-'+activityRank,edition,state,
      });
      const chats=[
        chat('@mainline-'+version,'主线推导',18),
        chat('@mainline-'+version,'研究记录',19),
        chat('h_evolution','不同版本',1,version+1),
        chat('h_evolution','已归档',2,version,'archived'),
        ...Array.from({length:10},(_,i)=>chat('h_evolution','旧对话'+i,5+i)),
        chat('h_evolution','投影误差分析',4),
        chat('h_evolution','三维轨迹的对比',3),
        chat(experiments[0],'算子迁移的证明思路',15),
        chat('seqft_order1','一阶项验证',16),
        chat('seqlora_trace','低秩变化追踪',17),
      ];
      KuroMimiWorkbench.mountExploreWorkbench({
        bridge,container:document.querySelector('#content'),
        data:{...data,goal:'',versions,experiments,leaves},chats,
        pins:{chat:['binding-5'],experiment:[]},running:[],
      });
    },{version,shared});
    for (const version of [1,2]) {
      await mountFull(version);
      if (version===1) {
        const width = await p.locator('.km-svg-spine-node .km-node-card').first().evaluate(el=>el.getBoundingClientRect().width);
        assert(Math.abs(width-232)<2,'wide screen mainline width ' + width);
      }
      const side = version===1 ? 'right' : 'left';
      await target.locator('.km-leaf-title').click();
      assert.equal(await count('.km-svg-branch.side-'+side+'[d*="C"]'),5);
      const prunedSide = side==='right' ? 'left' : 'right';
      const curves = p.locator('.km-svg-branch.side-'+prunedSide);
      assert.equal(await curves.count(),5);
      assert(await curves.evaluateAll(edges=>edges.every(edge=>
        /^M [^A-Z]+ C [^A-Z]+$/.test(edge.getAttribute('d')) &&
        getComputedStyle(edge).strokeDasharray!=='none' && edge.hasAttribute('marker-end'))));
      assert.equal(await count('.km-svg-stem'),0);
      assert.equal(await count('.km-svg-spine-line'),version);
      assert.equal(await count('.km-svg-leaf-node .km-leaf-chat'),15);
      assert.deepEqual(await target.locator('.km-leaf-chat text').allTextContents(),
        ['三维轨迹的对比','投影误差分析', ...Array.from({length:10},(_,i)=>'旧对话'+i)]);
      assert.deepEqual(await p.locator('.km-svg-spine-node .km-leaf-chat text').allTextContents(),
        ['主线推导','研究记录']);
      assert(await target.evaluate(el=>Array.from(el.querySelectorAll('.km-leaf-chat')).every(row=>
        row.getBoundingClientRect().bottom < el.querySelector('.km-node-card').getBoundingClientRect().bottom)));
      assert.match(await target.locator('.km-node-meta').textContent(),/12 对话.*3 证据/);
      const center = await selectedCenter();
      for (const name of ['h_evolution',...peers]) {
        const button=p.locator('.km-svg-leaf-node[aria-label="'+name+'"] .km-node-meta');
        await button.click();
        assert.deepEqual(await p.locator('.km-file.is-opening').evaluateAll(nodes=>
          [...new Set(nodes.map(n=>n.dataset.owner))]),[name]);
        assert.deepEqual(await sources(),peers);
        assert(Math.abs(await selectedCenter()-center)<1);
      }
      await p.waitForTimeout(420);
      assert.equal(await count('.km-file [role=treeitem]'),5);
      assert.equal(await count('.km-file>path[marker-start][marker-end]'),5);
      assert.equal(await count('.km-peer-flow[marker-start][marker-end]'),2);
      assert.equal(await count('.km-svg-branch[marker-end]'),10);
      const routes=await p.locator('.km-peer-flow').evaluateAll(lines=>lines.map(l=>({
        x:l.getPointAtLength(0).x, outer:l.getPointAtLength(l.getTotalLength()/2).x,
        end:l.getPointAtLength(l.getTotalLength()).y,
      })));
      assert(routes.every(r=>side==='right'?r.outer>r.x:r.outer<r.x));
      assert(Math.abs(routes[0].end-routes[1].end)>=9);
      await p.mouse.move(5,5);
      await p.waitForTimeout(240);
      if (process.env.KM_TEST_SHOTS) await p.locator('.km-tree-svg').screenshot({
        path:path.join(process.env.KM_TEST_SHOTS,'full-'+side+'.png')});
      await target.locator('.km-node-meta').press('Enter');
      await p.waitForFunction(()=>document.querySelectorAll('.km-file').length===2);
      assert.deepEqual(await sources(),peers);
    }
    const treeBubble = await p.locator('.km-leaf-chat path').first().evaluate(el=>({
      d:el.getAttribute('d'),stroke:getComputedStyle(el).stroke,width:getComputedStyle(el).strokeWidth
    }));
    await p.getByRole('button',{name:'紧凑列表'}).click();
    for (const group of ['.km-list-spine','.km-list-leaf']) {
      const bubbles = p.locator(group+' .km-list-chat svg');
      assert.equal(await bubbles.count(), group==='.km-list-spine' ? 2 : 15);
      assert(await bubbles.evaluateAll((icons,tree)=>icons.every(svg=>{
        const path=svg.querySelector('path'), style=getComputedStyle(path), box=svg.getBoundingClientRect();
        return box.width===13 && box.height===13 && path.getAttribute('d')===tree.d &&
          style.stroke===tree.stroke && style.strokeWidth===tree.width && parseFloat(style.strokeWidth)===1.1;
      }),treeBubble));
    }
    console.log('PASS compact list uses 13px icons with the tree path, stroke weight and color');
    await p.getByRole('button',{name:'树',exact:true}).click();
    // Three sources can use distinct ports in a wide pane. A narrow
    // pane must join the last pair without hiding either source.
    await p.evaluate(()=>{
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {data,bridge}=window.fixture;
      delete bridge.getState().exploreTab;
      const names=['focus','first','second','third'];
      const leaves=Object.fromEntries(names.map((name,i)=>[name,{verdict:'support',
        modified:10-i,included:true,evidence:['outputs/'+name+'/plot.svg']}]));
      const chats=['very_long_note_'+'🧪_'.repeat(25)+'_01','second_chat','third_chat'].map((note,i)=>({
        experiment:'focus',note,binding:'focus'+i,activityRank:i+1,
      }));
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
        data:{...data,leaves,experiments:names,versions:[{version:1,experiments:names,attachments:[]}],
          conclusions:Object.fromEntries(names.map(n=>[n,'sample']))},
        chats,pins:{chat:[],experiment:[]},running:['focus']});
    });
    const focusCard=p.locator('.km-svg-leaf-node[aria-label="focus"]');
    await focusCard.locator('.km-leaf-title').click();
    await focusCard.locator('.km-node-meta').click();
    const intact=async()=>{
      assert.deepEqual(await sources(),['first','second','third']);
      assert.equal(await count('.km-file'),1);
      assert(await focusCard.evaluate(n=>{
        const rect=n.querySelector('rect').getBoundingClientRect();
        return [...n.querySelectorAll('text')].every(t=>{
          const box=t.getBoundingClientRect();
          return box.left>=rect.left && box.right<=rect.right && box.bottom<=rect.bottom;
        });
      }));
    };
    await intact();
    assert.equal(await count('.km-peer-flow[marker-end]'),3);
    await p.emulateMedia({colorScheme:'dark'});
    const divider=p.locator('.km-tree-divider');
    const handle=await divider.boundingBox();
    await p.mouse.move(handle.x+handle.width/2,handle.y+100);
    await p.mouse.down();
    await p.mouse.move(540,handle.y+100,{steps:8});
    await p.mouse.up();
    await p.waitForFunction(()=>document.querySelectorAll('.km-peer-flow[marker-end]').length===2);
    await intact();
    await p.waitForTimeout(310);
    if (process.env.KM_TEST_SHOTS) await p.locator('.km-tree-svg').screenshot({
      path:path.join(process.env.KM_TEST_SHOTS,'narrow-dark.png')});
    await divider.dblclick();
    await p.waitForFunction(()=>document.querySelectorAll('.km-peer-flow[marker-end]').length===3);
    await intact();
    await p.emulateMedia({colorScheme:'light'});
    await mountFull(1,true);
    assert.equal(await count('.km-leaf-chat'),0);
    await p.evaluate(()=>{delete window.fixture.bridge.getState().shared;});
    await p.setViewportSize({width:1900,height:1120});
    console.log('PASS activity order, historic and shared scope, five separate files, left/right arcs, anchored selection');
    // A short label, two lines, and two long names that differ only at the end.
    const names = ['#A_B~*' + String.fromCharCode(96) + '实验', 'cross_modal_attention_mask_alignment_v3',
      '实验_very_long_' + 'attention_'.repeat(10) + 'v01',
      '实验_very_long_' + 'attention_'.repeat(10) + 'v02', 'pruned_A_B'];
    await p.evaluate(names => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {data,bridge}=window.fixture;
      delete bridge.getState().exploreTab;
      data.experiments=names;
      data.versions[0].experiments=names;
      for (const [i,key] of names.entries()) {
        data.leaves[key]={verdict:i===4?'pruned':'support',included:i!==4,modified:10-i,
          evidence:['outputs/'+key+'/example_chart_03.png','outputs/'+key+'/example_chart_04.png']};
        data.conclusions[key]='Only show this sentence in the inspector';
      }
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),data,
        chats:[],pins:{chat:[],experiment:[]},running:[]});
    },names);
    const nodes = p.locator('.km-svg-leaf-node');
    await nodes.first().waitFor();
    const labels = await nodes.evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.getAttribute('aria-label'),
      [...n.querySelectorAll('.km-leaf-title')].map(t=>t.textContent)])));
    assert.deepEqual(labels[names[0]],[names[0]]);
    assert.equal(labels[names[1]].length,2);
    assert.equal(labels[names[1]].join(''),names[1]);
    for(const name of names.slice(2,4)){
      assert.equal(labels[name].length,2);
      assert(labels[name][1].endsWith(name.slice(-3)));
    }
    assert.equal(await count('.km-svg-leaf-node .km-node-sub'),0);
    for(const side of ['left','right']) await p.locator('.km-svg-leaf-node.side-'+side+' .km-node-meta').first().click();
    assert.equal(await count('.km-file'),4);
    await p.waitForTimeout(350);
    assert(await nodes.evaluateAll(ns=>ns.every(n=>[...n.querySelectorAll('.km-leaf-title')].every(t=>
      t.getComputedTextLength()<=Number(n.querySelector('rect').getAttribute('width'))-24))));
    assert.match(await p.locator('.km-file text').first().textContent(),/03\.png$/);
    if (process.env.KM_TEST_SHOTS) await p.screenshot({path:path.join(process.env.KM_TEST_SHOTS,'titles.png')});
    await p.getByRole('button',{name:'紧凑列表'}).click();
    assert.equal(await count('.km-list-leaf-sub'),0);
    assert((await p.locator('.km-list-leaf-title strong').allTextContents()).includes(names[0]));
    console.log('PASS literal special characters, title height and width, suffix, both sides, compact list');
    // Historical adjudication belongs to the panel and carries the selected edition and tree revision.
    for (const role of ['read','experiment','full']) {
      await p.evaluate(role => {
        KuroMimiWorkbench.unmountExploreWorkbench();
        const {bridge}=window.fixture;
        delete bridge.getState().exploreTab;
        const versions=[{version:1,attachments:[],experiments:['prior']},{version:2,attachments:[],experiments:[]}];
        const prior={verdict:'support',included:true,evidence:[
          'outputs/prior/report/notes.md','outputs/prior/tab/data.csv','outputs/prior/other/data.csv','outputs/prior/raw/record.csv'
        ],sourceRevision:'abc',conclusionDeferred:true};
        const data={versions,role,experiments:[],leaves:{prior},revision:'rev1',conclusions:{prior:'excerpt…'}};
        window.saved=[];
        bridge.call=async(name,args)=>{
          if(name!=='explore_leaf_save') return {};
          window.saved.push(args);
          return {leaf:{...prior,conclusionDeferred:undefined,verdict:args.verdict,included:false},revision:'rev2'};
        };
        KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
          data,chats:[],pins:{chat:[],experiment:[]},running:[]});
      },role);
      await click('.km-svg-leaf-node[aria-label="prior"]');
      assert.equal(await p.getByText(/允许本设备当前主线/).count(),0);
      const tags = p.getByRole('group',{name:'已绑定的关键证据'});
      const note = tags.getByRole('button',{name:'notes.md',exact:true});
      assert.equal(await note.getAttribute('title'),'outputs/prior/report/notes.md');
      assert.equal(await tags.getByRole('button',{name:/data.csv/}).count(),2);
      assert.equal(await tags.getByRole('button',{name:/record.csv/}).isDisabled(),true);
      await note.click();
      await p.getByText('Preview outputs/prior/report/notes.md',{exact:true}).waitFor();
      await tags.getByRole('button',{name:'prior/tab/data.csv'}).click();
      await p.getByText('Preview outputs/prior/tab/data.csv',{exact:true}).waitFor();
      const refute = p.locator('.km-verdict-pill.verdict-refute');
      assert.equal(await refute.isEnabled(),role!=='read');
      if(role!=='read'){
        await refute.click();
        await p.locator('.km-verdict-pill.verdict-refute[aria-checked=true]').waitFor();
        assert.deepEqual(await p.evaluate(()=>window.saved),[{id:'t',experiment:'prior',version:'1',revision:'rev1',verdict:'refute'}]);
        await p.getByRole('button',{name:'加载完整结论'}).waitFor();
      }
    }
    console.log('PASS historical experimental verdicts, role permissions and deferred conclusion');
    // A pruned subtree grows outwards on its own side. Cross-edition continuations never get a lateral edge.
    await p.setViewportSize({width: 2048, height: 1200});
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {bridge} = window.fixture;
      delete bridge.getState().exploreTab;
      bridge.getState().shared = false;
      window.advance = [];
      const base = {kind:'experiment',limit:128000,base:96000,cause:'upstream',used:900,weights:[35,40,15,5,5],priority:[35,40,15,5,5],sizes:[100,200,100,100,50],first:[100,150,100,100,50]};
      const fallback = bridge.call;
      bridge.call = async (name,a) => name==='context_budget' ? base : fallback(name,a);
      bridge.progressExperiment = (version, name) => window.advance.push([version, name]);
      const names = ['A','B','C','D','E','F'];
      const leaves = {};
      const stage = (name, parent, verdict='active') => {
        leaves[name] = {experimentId:'id-'+name, verdict, evidence:['outputs/'+name+'/test.md']};
        if (parent) Object.assign(leaves[name],{continuedFrom:'id-'+parent,
          continuation:{source:parent,version:2,references:true,relation:'progress'}});
      };
      stage('A'); stage('B','A','pruned'); stage('C','B','pruned'); stage('D','B','pruned');
      stage('E','A','support'); stage('F'); stage('old');
      Object.assign(leaves.F,{continuedFrom:'id-old',continuation:{source:'old',version:1,references:true,relation:'continuation'}});
      const versions = [{version:1,experiments:['old'],attachments:[]},{version:2,experiments:names,attachments:[]}];
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
        data:{versions,leaves,experiments:names,role:'full',allowed:true,conclusions:{},revision:'stages',contextSchema:2},
        chats:[{experiment:'C',binding:'sparse',note:'仅直接来源',agents:{codex:{current:[{source:'e:B',kind:'auto'}],latest:[],budget:{...base,used:812,limit:24000,base:undefined,seq:1}},antigravity:{current:[],latest:[]}}}],pins:{chat:[],experiment:[]},running:[]});
    });
    const cardFor = name => p.locator('.km-svg-leaf-node[data-experiment="'+name+'"]');
    const stageRoutes = () => p.locator('.km-svg-branch.km-flow').evaluateAll(paths=>paths.map(path=>path.dataset.stage).sort());
    await cardFor('F').locator('.km-leaf-title').click();
    assert.deepEqual(await stageRoutes(),['F','old']);
    assert.equal(await count('.km-upstream.km-reverse[data-stage="old"]'),1);
    assert.equal(await count('.is-origin[data-experiment="old"]'),1);
    await cardFor('C').locator('.km-leaf-title').click();
    assert.equal(await count('.is-origin'),0);
    assert.deepEqual(await stageRoutes(),['A','B','C']);
    assert.equal(await count('.km-flow.km-upstream[data-stage="B"]'),1);
    await click('.km-chat-jump');
    assert.deepEqual(await stageRoutes(),['B','C']);
    const meter=p.locator('.km-inspector-header + .km-budget .km-budget-toggle');
    assert.match(await meter.innerText(),/Codex 已交付.*812.*24,000/s);
    await meter.click();
    assert.match(await p.locator('.km-budget-grid').innerText(),/\+50/);
    await p.locator('.km-agent-ref[title^=Antigravity]').click();
    assert.match(await p.locator('.km-budget').innerText(),/暂无/);
    await click('.km-chat-jump');
    assert.match(await meter.innerText(),/Codex/);
    await click('.km-chat-jump');
    assert.deepEqual(await stageRoutes(),['A','B','C']);
    assert.equal(await count('.km-flow.km-upstream[data-stage="B"]'),1);
    await meter.waitFor();
    assert.match(await meter.innerText(),/预计用量.*900.*128,000/s);
    if(await meter.getAttribute('aria-expanded')!=='true')await meter.click();
    assert.match(await p.locator('.km-budget-growth').innerText(),/直接上游.*128,000.*96,000/);
    console.log('PASS budget header, weighted growth, per-client delivery, no record and preview restore');
    assert.equal(await count('.km-svg-branch[data-parent]'),3);
    assert.equal(await count('.km-continuation-jump'),1);
    const xCenter = async name => cardFor(name).evaluate(el=>el.getBoundingClientRect().x);
    assert(await xCenter('C') > await xCenter('B') && await xCenter('B') > await xCenter('A'));
    assert.equal(await xCenter('C'),await xCenter('D'));
    for (const name of ['A','B','C','D','E']) await cardFor(name).locator('.km-node-meta[role=button]').click();
    assert.equal(await count('.km-file'),5);
    assert(await p.locator('.km-svg-leaf-node > .km-node-card,.km-file .km-node-card')
      .evaluateAll(cards=>cards.map(c=>c.getBoundingClientRect()).every((a,i,all)=>
        all.every((b,j)=>i===j || a.bottom<=b.top || a.top>=b.bottom || a.right<=b.left || a.left>=b.right))));
    await cardFor('B').locator('.km-stage-toggle').click();
    assert.equal(await cardFor('C').count(),0);
    assert.equal(await cardFor('D').count(),0);
    assert.deepEqual(await stageRoutes(),['A','B']);
    await cardFor('B').locator('.km-leaf-title').click({button:'right'});
    await p.getByRole('menuitem',{name:'继续推进'}).click();
    assert.deepEqual(await p.evaluate(()=>window.advance),[[2,'B']]);
    await p.getByRole('button',{name:'紧凑列表'}).click();
    assert.equal(await count('.km-list-leaf[data-experiment="C"]'),0);
    await p.getByRole('button',{name:'展开后续实验 · B'}).click();
    assert.deepEqual(await p.locator('.km-list-leaf').evaluateAll(rows=>rows.map(r=>r.dataset.experiment)),
      ['A','B','C','D','E','F','old']);
    await p.locator('.km-list-leaf[data-experiment="C"]').click({button:'right'});
    await p.getByRole('menuitem',{name:'继续推进'}).click();
    assert.deepEqual(await p.evaluate(()=>window.advance),[[2,'B'],[2,'C']]);
    await p.locator('.km-list-leaf[data-experiment="old"]').click({button:'right'});
    assert.equal(await p.getByRole('menuitem',{name:'继续推进'}).count(),0);
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {bridge} = window.fixture;
      delete bridge.getState().exploreTab;
      const names = Array.from({length:14},(_,i)=>'step-'+i);
      const leaves = Object.fromEntries(names.map((name,i)=>[name,{experimentId:name,verdict:'active',
        continuedFrom:names[i-1],continuation:i ? {relation:'progress',source:names[i-1],version:1} : undefined}]));
      const versions = [{version:1,experiments:names,attachments:[]}];
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
        data:{versions,leaves,experiments:names,role:'full',allowed:true,conclusions:{},revision:'long'},
        chats:[],pins:{chat:[],experiment:[]},running:[]});
    });
    await cardFor('step-13').dispatchEvent('click');
    await p.waitForFunction(() => {
      const r=document.querySelector('[data-experiment="step-13"] .km-node-card').getBoundingClientRect();
      const stage=document.querySelector('.km-svg-scroll').getBoundingClientRect();
      return r.width>140 && r.right<stage.right && r.left>stage.left;
    });
    assert.equal((await stageRoutes()).length,14);
    await cardFor('step-1').locator('.km-stage-toggle').dispatchEvent('click');
    await p.waitForFunction(() => {
      const r=document.querySelector('[data-experiment="step-1"] .km-node-card').getBoundingClientRect();
      const stage=document.querySelector('.km-svg-scroll').getBoundingClientRect();
      return r.right<stage.right && r.left>stage.left;
    });
    console.log('PASS horizontal stages, focused path, evidence clearance, menus and folding across views');
    // Grouped arcs use the outermost visible stage, without granting it context.
    for (const version of [1,2]) {
      await p.evaluate(version => {
        KuroMimiWorkbench.unmountExploreWorkbench();
        const {bridge} = window.fixture;
        delete bridge.getState().exploreTab;
        const leaves = {}, conclusions = {};
        function stage(name, parent, included=true) {
          leaves[name] = {experimentId:name,verdict:'support',included,modified:100-Object.keys(leaves).length,
            evidence:['outputs/'+name+'/report.md'],continuedFrom:parent,
            continuation:parent && {relation:'progress',source:parent,version,references:true}};
          conclusions[name] = 'result';
        }
        stage('A'); stage('B','A'); stage('C','B',false); stage('fork','A');
        stage('gap',null,false); stage('g2','gap',false); stage('g3','g2',false); stage('g4','g3',false);
        stage('P'); stage('Q','P'); stage('other');
        const experiments = Object.keys(leaves);
        const versions = Array.from({length:version},(_,i)=>({version:i+1,experiments:i+1===version?experiments:[],attachments:[]}));
        const chats = [{experiment:'P',binding:'only-b',note:'read B',agents:{
          codex:{current:[{source:'e:B',kind:'manual'}],latest:[]},
          antigravity:{current:[],latest:[]}}}];
        KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
          data:{versions,leaves,experiments,role:'full',allowed:true,conclusions,revision:'groups',contextSchema:2},
          chats,pins:{chat:[],experiment:[]},running:[]});
      },version);
      const arc = p.locator('.km-peer-flow[data-source="C"][data-target="Q"]');
      await cardFor('P').dispatchEvent('click');
      assert.deepEqual(await sources(),['C','other']);
      assert.deepEqual(JSON.parse(await arc.getAttribute('data-sources')).sort(),['A','B','fork']);
      assert.deepEqual(await stageRoutes(),['P','Q']);
      assert.equal(await count('.km-group-link[data-stage="B"]'),1);
      assert.equal(await count('.km-group-link[data-stage="g4"]'),0);
      for (const key of ['A','C','Q']) await cardFor(key).locator('.km-node-meta[role=button]').dispatchEvent('click');
      await p.waitForTimeout(420);
      assert.deepEqual(await sources(),['C','other']);
      const geometry = await arc.evaluate(line=>{
        const map = line.getScreenCTM();
        const point = t => line.getPointAtLength(line.getTotalLength()*t).matrixTransform(map);
        const card = name => document.querySelector('[data-experiment="'+name+'"] > .km-node-card').getBoundingClientRect();
        const boxes = [...document.querySelectorAll('.km-node-card')].map(n=>n.getBoundingClientRect());
        const points = Array.from({length:201},(_,i)=>point(i/200));
        return {clear:!points.some(p=>boxes.some(r=>p.x>r.left && p.x<r.right && p.y>r.top && p.y<r.bottom)),
          start:point(0).x,end:point(1).x,c:card('C').toJSON(),q:card('Q').toJSON()};
      });
      assert(geometry.clear,'group arc intersects a card');
      const side = version===1 ? 'right' : 'left';
      assert(Math.abs(geometry.start-geometry.c[side])<3 && Math.abs(geometry.end-geometry.q[side])<3);
      await click('.km-chat-jump');
      assert.deepEqual(await sources(),['C']);
      assert.deepEqual(JSON.parse(await arc.getAttribute('data-sources')),['B']);
      assert.equal(await count('.km-peer-flow.km-manual'),1);
      await cardFor('A').locator('.km-stage-toggle').dispatchEvent('click');
      assert.deepEqual(await sources(),['A']);
      assert.deepEqual(JSON.parse(await p.locator('.km-peer-flow').getAttribute('data-sources')),['B']);
      await cardFor('A').locator('.km-stage-toggle').dispatchEvent('click');
      await cardFor('B').dispatchEvent('click');
      assert.deepEqual(await sources(),['Q','other']);
      assert.equal(await count('.km-peer-flow[data-target="C"]'),2);
      console.log('PASS grouped peer arcs, outer ports, fold, receipt, file and stage clearance',side);
    }
    // An experiment can look up an included result even if the mainline's L0
    // cap omitted it. Selecting a receipt must then remove all unread peers.
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {bridge} = window.fixture;
      delete bridge.getState().exploreTab;
      const experiments = ['G','I','other','pruned','blank','private'];
      const versions = [{version:1, experiments:['past','archived'], archived:['archived'], attachments:[]},
        {version:2, experiments, attachments:[]}];
      const leaves = Object.fromEntries([...experiments,'past','archived'].map(n =>
        [n,{verdict:n==='pruned'?'pruned':'support',included:n!=='private',evidence:[]}]));
      leaves.G.included = false;
      const conclusions = Object.fromEntries(Object.keys(leaves).map(n => [n,n==='blank'?'':n]));
      const data = {versions,experiments,leaves,conclusions,contextSchema:2,
        contextLimits:{2:{sources:[],spine:[2],byFocus:{}}},revision:'peer',role:'full',allowed:true};
      const chats = [{experiment:'G',binding:'receipt',note:'查阅 I',agents:{
        codex:{current:[{source:'e:I',kind:'manual'}],latest:[]},
        antigravity:{current:[],latest:[]}}}];
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
        data,chats,pins:{chat:[],experiment:[]},running:[]});
    });
    await p.locator('.km-svg-spine-node').first().dispatchEvent('click');
    assert.deepEqual(await stageRoutes(),['I','other','past']);
    await cardFor('G').dispatchEvent('click');
    const add = p.getByRole('button',{name:'在同步页筛选成果'});
    assert.ok(await add.evaluate(b=>b.parentElement.classList.contains('km-block-head') &&
      b.previousElementSibling.textContent==='关键证据' &&
      Math.abs(b.getBoundingClientRect().right-b.parentElement.getBoundingClientRect().right)<2));
    assert.deepEqual(await sources(),['I','other']);
    assert.deepEqual(await stageRoutes(),['G','past']);
    assert.equal(await count('.km-svg-spine-line.km-flow'),1);
    await click('.km-chat-jump');
    assert.deepEqual(await sources(),['I']);
    assert.equal(await count('.km-peer-flow.km-manual'),1);
    assert.deepEqual(await stageRoutes(),['G']);
    await click('.km-agent-ref[title^=Antigravity]');
    assert.equal(await count('.km-flow'),0);
    await cardFor('past').dispatchEvent('click');
    assert.deepEqual(await stageRoutes(),['past']);
    assert.deepEqual(await sources(),[]);
    console.log('PASS available peers, historical trunk, empty receipt, manual read and edition boundaries');
    // A mainline estimate must follow both the checkbox and the delayed summary.
    await p.evaluate(() => {
      KuroMimiWorkbench.unmountExploreWorkbench();
      const {bridge} = window.fixture;
      delete bridge.getState().exploreTab;
      let included=false, summarized=false;
      const leaf=()=>({verdict:'support',included,summary:summarized?'short':'',evidence:[]});
      const experiments=['dynamic'];
      const data={versions:[{version:1,experiments,attachments:[]}],experiments,
        leaves:{dynamic:leaf()},conclusions:{dynamic:'正文'.repeat(900)},contextSchema:2,
        revision:'rev0',role:'full',allowed:true};
      bridge.call=async (name,args)=>{
        if(name==='explore_leaf_save'){
          included=args.included;
          return {revision:included?'rev1':'rev3',leaf:leaf()};
        }
        if(name==='explore_summarize'){
          await new Promise(done=>window.finishSummary=done);
          summarized=true;
          return {revision:'rev2',leaf:leaf()};
        }
        if(name==='context_budget'){
          const used=!included?400:summarized?555:2200;
          return {kind:args.experiment?'experiment':'mainline',sizes:[2,20,used-120,20],
            experiments:{loaded:+included,partial:0,onDemand:0},used,limit:96000,total:used+9000,totalLimit:400000,
            weights:[65,0,0,25,10],first:[0,0,0,0]};
        }
        return {};
      };
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),
        data,chats:[],pins:{chat:[],experiment:[]},running:[]});
    });
    const mainNode=p.locator('.km-svg-spine-node').first();
    await mainNode.dispatchEvent('click');
    await meter.click();
    const expectEstimate=async (amount,total)=>{
      await p.waitForFunction(([amount,total])=> {
        const el=document.querySelector('.km-budget');
        return el?.innerText.includes(amount+' / 96,000')&&el.innerText.includes(total+' / 400,000');
      },[amount,total]);
    };
    await expectEstimate('400','9,400');
    await cardFor('dynamic').dispatchEvent('click');
    await p.locator('.km-inclusion input').check();
    await mainNode.dispatchEvent('click');
    await expectEstimate('2,200','11,200');
    assert.deepEqual(await stageRoutes(),['dynamic']);
    await p.evaluate(()=>window.finishSummary());
    await expectEstimate('555','9,555');
    await cardFor('dynamic').dispatchEvent('click');
    await p.locator('.km-inclusion input').uncheck();
    await mainNode.dispatchEvent('click');
    await expectEstimate('400','9,400');
    assert.deepEqual(await stageRoutes(),[]);
    console.log('PASS live L0 and total estimate on include, delayed summary and removal');

    assert.deepEqual(errors, []);
    console.log(
      'PASS tree, temporary evidence, preview, delivery scopes, no host calls, viewport and reduced motion',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
