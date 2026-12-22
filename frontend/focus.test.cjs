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
          agents: { codex: { current: refs, latest: refs }, antigravity: { current: [], latest: [] } },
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
    await click('.km-peer-flow[data-source="a"]');
    assert.equal(await count('.km-context[open] .km-delivery'),1);
    assert.match(await p.locator('.km-delivery').first().innerText(),/历史主动获取/);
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
      data.experiments = ['a','b','c','d','e','f'];
      data.versions[0].experiments = data.experiments;
      for (const [i,key] of data.experiments.entries()) {
        data.leaves[key] = {verdict:'support', included:true, evidence:Array.from({length: i===0? 8 : 3},
          (_,n)=> 'outputs/'+key+'/long-evidence-file-name-'+n+'.md')};
        data.conclusions[key] = '实验结果 '+key;
      }
      KuroMimiWorkbench.mountExploreWorkbench({bridge,container:document.querySelector('#content'),data,
        chats:[],pins:{chat:[],experiment:[]},running:[]});
    });
    const toggles = p.locator('.km-node-meta[role=button]');
    await p.locator('.km-svg-leaf-node .km-leaf-title').nth(2).click();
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
      assert.equal(await count('.km-leaf-chat'),5);
      assert.deepEqual(await target.locator('.km-leaf-chat text:not(.km-chat-more)').allTextContents(),
        ['三维轨迹的对比','投影误差分析']);
      assert.equal(await target.locator('.km-chat-more').textContent(),'另 10 条');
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
