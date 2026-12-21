const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage({ viewport: { width: 1680, height: 940 } });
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
    for (const i of [0,1,2]) await toggles.nth(i).click();
    await p.locator('.km-svg-leaf-node .km-leaf-title').nth(2).click();
    assert.equal(await count('.km-peer-flow'),0);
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
    const dash = () => p.locator('.km-flow').first().evaluate(n=>getComputedStyle(n).strokeDashoffset);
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
