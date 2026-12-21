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
    await p.setContent('<main><section id="content"></section></main>');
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
