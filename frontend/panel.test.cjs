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
              files: args.experiment ? [
                { path: args.experiment + '/figure.png', size: 68 },
                { path: args.experiment + '/chart.HTML', size: 120 },
                { path: args.experiment + '/conclusion.md', size: 8 },
              ] : [],
            },
            published_read: {
              data: btoa('# Result'), size: 8,
            },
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
    const agy = await b.newPage({viewport:{width:360,height:840}});
    agy.setDefaultTimeout(6500);
    agy.on('pageerror', e => errors.push(e.message));
    await agy.setContent(panel(true).replace('<script src="/preload.js"></script>', '<script>(' + host + ')(true)</script>'));
    await agy.locator('.sync-tree .exp-toggle').first().click();
    const doc = agy.locator('.sync-tree [title$="/conclusion.md"]').last();
    const dock = agy.locator('#reader-dock');
    const inline = async () => {
      await doc.click();
      await dock.getByText('Result', {exact:true}).waitFor();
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
    await agy.waitForFunction(() => window.preview?.uri.endsWith('/figure.png'));
    assert.equal(await agy.evaluate(() => window.preview.tabType), 'fileView');
    assert.equal(await dock.isVisible(), false);
    assert.deepEqual(await previewCounts(), [1, 1, 2]);
    await agy.evaluate(() => {
      sidecar.ui.toggleAuxPane = () => {
        calls.push('pane');
        return new Promise(resolve => setTimeout(() => {window.paneReady = true; resolve(true);}, 3200));
      };
    });
    await doc.click();
    await agy.waitForFunction(() => window.paneReady);
    assert.equal(await dock.isVisible(), false);
    assert.deepEqual(await previewCounts(), [2, 2, 2]);
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); return false;};});
    await inline();
    await agy.evaluate(() => {sidecar.ui.toggleAuxPane = () => {calls.push('pane'); throw Error('no pane');};});
    await inline();
    assert.deepEqual(await previewCounts(), [4, 4, 4]);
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
        html.replace('<script src="/preload.js"></script>', script) : script + html});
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
  console.log(String(e).slice(0, 410));
  process.exitCode = 1;
});
