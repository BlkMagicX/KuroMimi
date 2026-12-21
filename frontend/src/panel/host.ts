'use strict';
// Shared Antigravity host bridge supporting both:
// 1. Native Sidecar Web UI (window.sidecar injected by /preload.js, providing
//    window.sidecar.ui.toggleConversation(convId) for instant Split-View / direct
//    conversation opening and window.sidecar.ui.toggleAuxPane for side-pane file views).
// 2. Inline MCP App fallback (@modelcontextprotocol/ext-apps) when invoked as an inline tool card.
const AgyHost = (() => {
  const isSidecar = Boolean(globalThis.sidecar || document.documentElement.dataset.kuromimiHost === 'sidecar');
  const extApps = !isSidecar ? globalThis.McpExtApps : null;
  const app = extApps ? new extApps.App({ name: 'KuroMimi', version: '__KUROMIMI_VERSION__' }, {}) : null;

  const passthroughSchema = {
    '~standard': {
      version: 1,
      vendor: 'kuromimi',
      validate(value) {
        return { value };
      },
    },
    parse(value) {
      return value;
    },
    safeParse(value) {
      return { success: true, data: value };
    },
  };

  let connected = false;
  let hostCapabilities: Record<string, unknown> = {};
  let nativeFileSupported = true;
  const themeListeners = new Set<(context: unknown) => void>();

  function notifyThemeListeners(ctx) {
    for (const fn of themeListeners) {
      try {
        fn(ctx);
      } catch {}
    }
  }

  function syncSidecarTheme() {
    const root = document.documentElement;
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #ffffff)';
    root.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length >= 3) {
      const scale = c.startsWith('color(') ? 1 : 255;
      const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const theme = lum < 0.5 ? 'dark' : 'light';
      if (root.dataset.theme !== theme || root.style.colorScheme !== theme) {
        root.dataset.theme = theme;
        root.style.colorScheme = theme;
        notifyThemeListeners({ theme });
      }
    }
  }

  function applyTheme(ctx) {
    if (!ctx) return;
    const root = document.documentElement;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      try {
        extApps?.applyDocumentTheme?.(ctx.theme);
      } catch {}
      root.dataset.theme = ctx.theme;
      root.style.colorScheme = ctx.theme;
    }
    if (ctx.styles?.variables) {
      try {
        extApps?.applyHostStyleVariables?.(ctx.styles.variables);
      } catch {}
    }
    notifyThemeListeners(ctx);
  }

  function toFileUri(pathOrUri) {
    if (!pathOrUri) return '';
    if (pathOrUri.startsWith('file://')) return pathOrUri;
    let norm = String(pathOrUri).replace(/\\/g, '/');
    if (/^[A-Za-z]:\//.test(norm)) norm = '/' + norm;
    return 'file://' + norm.split('/').map(encodeURIComponent).join('/').replace(/^%2F/, '/');
  }

  function sidecarFetch(path, init) {
    const f = globalThis.sidecar?.fetch ? globalThis.sidecar.fetch.bind(globalThis.sidecar) : fetch;
    return f(path, init);
  }

  async function connect({
    onToolInput,
    onToolResult,
    onToolCancelled,
    onThemeChange,
  }: Record<string, (value: any) => any> = {}) {
    if (onThemeChange) themeListeners.add(onThemeChange);

    if (isSidecar) {
      connected = true;
      syncSidecarTheme();
      const observer = new MutationObserver(() => syncSidecarTheme());
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style', 'class'],
      });
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncSidecarTheme);
      // Side-pane views belong to a conversation and can open sibling fileView tabs there;
      // full-page SIDEBAR views have no side-pane host until a conversation opens, so the user must first open a conversation.
      nativeFileSupported = Boolean(globalThis.sidecar?.conversationId && globalThis.sidecar?.ui?.toggleAuxPane);
      return {
        hostContext: { theme: document.documentElement.dataset.theme || 'light' },
        hostCapabilities: {},
      };
    }

    app.ontoolinput = (params) => {
      if (onToolInput) onToolInput(params);
    };
    app.ontoolresult = (result) => {
      if (onToolResult) onToolResult(result);
    };
    app.ontoolcancelled = (params) => {
      if (onToolCancelled) onToolCancelled(params);
    };
    app.onhostcontextchanged = (ctx) => {
      applyTheme(ctx);
    };

    await app.connect();
    connected = true;
    hostCapabilities = app.getHostCapabilities() || {};
    applyTheme(app.getHostContext());
    nativeFileSupported = Boolean(hostCapabilities.message || hostCapabilities.updateModelContext);
    return {
      hostContext: app.getHostContext(),
      hostCapabilities,
    };
  }

  async function callTool(name, args = {}) {
    if (isSidecar) {
      const meta: Record<string, string> = {};
      const convId = globalThis.sidecar?.conversationId;
      if (convId) meta.conversationId = convId;
      const resp = await sidecarFetch('/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, arguments: args, _meta: meta }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        return {
          isError: true,
          content: [{ type: 'text', text: errText || `Sidecar HTTP ${resp.status}` }],
        };
      }
      return await resp.json();
    }
    return app.callServerTool({ name, arguments: args });
  }

  async function citeEvidence(result: { cited?: boolean; contextText?: string }, name: string) {
    if (!result.cited) return false;
    const text = result.contextText;
    const label = 'KuroMimi 引用 · ' + name;
    if (isSidecar || !connected || !hostCapabilities?.updateModelContext || !text) return false;
    try {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text,
            _meta: { 'com.google.antigravity/ui': { label: label || 'KuroMimi' } },
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  async function sendMessage(text, { newConversation = false } = {}) {
    if (isSidecar || !connected || !hostCapabilities?.message || !text) return null;
    const params: Record<string, unknown> = {
      role: 'user',
      content: [{ type: 'text', text }],
    };
    if (newConversation) {
      params._meta = { 'com.google.antigravity/message': { target: 'new' } };
    }
    try {
      return await app.sendMessage(params);
    } catch {
      return null;
    }
  }

  async function openFileView(pathOrUri) {
    if (!connected || !pathOrUri) return false;
    const uri = toFileUri(pathOrUri);
    if (!uri.startsWith('file://')) return false;
    if (isSidecar) {
      if (!globalThis.sidecar?.conversationId || !globalThis.sidecar?.ui?.toggleAuxPane) {
        return false;
      }
      try {
        const result = await globalThis.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
        return result !== false && !result?.isError;
      } catch {
        return false;
      }
    }
    if (!nativeFileSupported) return false;
    try {
      const result = await app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        passthroughSchema,
      );
      if (result?.isError) return false;
      return true;
    } catch (err) {
      if (err?.code === -32601) nativeFileSupported = false;
      return false;
    }
  }

  async function openConversation(conversationId) {
    if (!conversationId) return false;
    try {
      if (globalThis.sidecar?.ui?.toggleConversation) {
        globalThis.sidecar.ui.toggleConversation(conversationId);
        return true;
      }
    } catch {}
    if (isSidecar || !connected || !app) return false;
    const attempts = [
      { method: 'com.google.antigravity/toggle-conversation', params: { conversationId } },
      { method: 'com.google.antigravity/open-conversation', params: { conversationId } },
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'conversation', conversationId },
      },
    ];
    for (const req of attempts) {
      try {
        const res = await app.request(req, passthroughSchema);
        if (res && !res.isError) return true;
      } catch {}
    }
    return false;
  }

  async function openLink(url) {
    if (!url) return false;
    if (isSidecar) {
      try {
        window.open(url, '_blank', 'noopener');
        return true;
      } catch {
        return false;
      }
    }
    if (!connected || !hostCapabilities?.openLinks) return false;
    try {
      await app.openLink({ url });
      return true;
    } catch {
      return false;
    }
  }

  async function copyText(text) {
    if (!text) return false;
    if (connected) {
      try {
        const res = await callTool('app_copy_clipboard', { text });
        if (!res?.isError && res?.structuredContent?.ok) return true;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  return {
    app,
    isSidecar,
    connect,
    callTool,
    citeEvidence,
    sendMessage,
    openFileView,
    openConversation,
    openLink,
    copyText,
    applyTheme,
    onThemeChange(fn) {
      themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    },
    get connected() {
      return connected;
    },
    get capabilities() {
      return hostCapabilities;
    },
    get canSendMessage() {
      return !isSidecar && Boolean(hostCapabilities?.message);
    },
    get nativeFiles() {
      if (isSidecar) {
        return Boolean(globalThis.sidecar?.conversationId && globalThis.sidecar?.ui?.toggleAuxPane);
      }
      return nativeFileSupported;
    },
    isDark() {
      const root = document.documentElement;
      if (root.dataset.theme === 'dark') return true;
      if (root.dataset.theme === 'light') return false;
      const scheme = getComputedStyle(root).colorScheme;
      return scheme === 'dark' || (scheme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    },
  };
})();
export default AgyHost;
