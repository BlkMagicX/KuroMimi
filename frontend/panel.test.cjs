const { chromium } = require('playwright'),
  assert = require('assert');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
function panel() {
  const root = mkdtempSync(join(tmpdir(), 'km-panel-'));
  try {
    const exe = join(__dirname, '../backend/target/debug/kuromimi-mcp');
    const input = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'resources/read',
      params: { uri: 'ui://kuromimi/workspace-' + require('./package.json').version + '.html' },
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
    const host = () => {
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
        const { name, arguments: args } = params;
        calls.push(name);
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
              files: args.experiment ? [{ path: args.experiment + '/figure.png', size: 68 }, { path: args.experiment + '/chart.HTML', size: 120 }] : [],
            },
            native_preview: { path: '/cache/' + args.path },
            activity_panel: { items: {}, members: {} },
            explore_read: { data: btoa('doc') },
            monitor_frame: { devices: [], processes: [] },
          }[name] || {};
        send({ id, result: { structuredContent: result } });
      });
    };
    await page.setContent('<script>(' + host + ')()</script>' + panel());
    await page.waitForSelector('.km-svg-leaf-node');
    assert(!(await page.evaluate(() => calls)).some((v) => v === 'explore_state' || v === 'chat_list'));
    await page.locator('.km-svg-scroll').dispatchEvent('wheel', { deltaY: -100, clientX: 450, clientY: 300 });
    const zoom = () => page.locator('.km-svg-scroll').evaluate((n) => n.style.getPropertyValue('--zoom'));
    const first = await zoom();
    assert(+first > 1);
    await page.locator('.km-svg-leaf-node').last().dispatchEvent('click');
    await page.getByText('添加实验目的', { exact: false }).first().click();
    await page.locator('.km-inspector-pane textarea').fill('draft');
    const tab = async (name) => page.locator('nav [data-page="' + name + '"]').click();
    await tab('Sync');
    await page.waitForSelector('.sync-tree .browser-item');
    await page.locator('.sync-tree .browser-item[title$="/figure.png"]').last().click();
    await page.waitForFunction(() => calls.some((v) => v.startsWith('opened:/cache/') && v.endsWith('/figure.png')));
    assert.equal(await page.locator('#reader-dock').isVisible(), false);
    await tab('Monitor');
    await page.waitForSelector('#content .device-panel');
    await tab('Settings');
    await tab('Explore');
    assert.equal(await page.locator('.km-inspector-pane textarea').inputValue(), 'draft');
    await page.evaluate(() => window.__kuromimiRefreshWorkbench());
    assert.equal(await zoom(), first);
    assert.equal(await page.locator('.km-inspector-pane textarea').inputValue(), 'draft');
    await tab('Sync');
    assert.equal(await page.evaluate(() => calls.filter((v) => v === 'native_preview').length), 1);
    await page.getByRole('button', {name:'文档',exact:true}).click();
    await page.locator('.sync-tree .browser-item[title$="/chart.HTML"]').last().click();
    await page.waitForFunction(() => calls.some((v) => v.startsWith('opened:/cache/') && v.endsWith('/chart.HTML')));
    assert(!await page.evaluate(() => calls.includes('published_read')));
    const agy = await b.newPage();
    await agy.evaluate(() => {window.sidecar = {conversationId: 'test', ui:{toggleAuxPane: (p) => window.preview = p}};});
    await agy.addScriptTag({path: join(__dirname,'../adapters/agy/plugins/kuromimi/ui/host.js')});
    assert.deepEqual(await agy.evaluate(async () => {
      await AgyHost.connect();
      await AgyHost.openFileView('file:///cache/chart.HTML');
      return window.preview;
    }), {tabType:'fileView', uri:'file:///cache/chart.HTML'});
    assert.deepEqual(errors, []);
    console.log('PASS panel startup, navigation, preview, refresh, zoom and drafts');
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.log(String(e).slice(0, 410));
  process.exitCode = 1;
});
