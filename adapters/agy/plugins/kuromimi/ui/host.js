"use strict";
// Shared Antigravity MCP App host bridge built on @modelcontextprotocol/ext-apps.
// Centralizes SDK lifecycle, theming, capability gating, tool calls, model context,
// native side-pane file viewing (com.google.antigravity/toggle-aux-pane), and clipboard.
const AgyHost = (() => {
  const { App, applyDocumentTheme, applyHostStyleVariables } = globalThis.McpExtApps;
  const app = new App({ name: 'KuroMimi', version: '__KUROMIMI_VERSION__' }, {});

  // Standard Schema v1 passthrough validator accepted by @modelcontextprotocol/ext-apps App.request().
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
  let hostCapabilities = {};
  let nativeFileSupported = true;
  const themeListeners = new Set();

  function applyTheme(ctx) {
    if (!ctx) return;
    const root = document.documentElement;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      try {
        applyDocumentTheme(ctx.theme);
      } catch {}
      root.dataset.theme = ctx.theme;
      root.style.colorScheme = ctx.theme;
    }
    if (ctx.styles?.variables) {
      try {
        applyHostStyleVariables(ctx.styles.variables);
      } catch {}
    }
    for (const fn of themeListeners) {
      try {
        fn(ctx);
      } catch {}
    }
  }

  function toFileUri(pathOrUri) {
    if (!pathOrUri) return '';
    if (pathOrUri.startsWith('file://')) return pathOrUri;
    let norm = String(pathOrUri).replace(/\\/g, '/');
    if (/^[A-Za-z]:\//.test(norm)) norm = '/' + norm;
    return 'file://' + norm.split('/').map(encodeURIComponent).join('/').replace(/^%2F/, '/');
  }

  async function connect({ onToolInput, onToolResult, onToolCancelled, onThemeChange } = {}) {
    if (onThemeChange) themeListeners.add(onThemeChange);

    // Register all handlers BEFORE app.connect() so no initial notification is missed.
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
    // Global view has no side pane (message & updateModelContext are absent there),
    // so enable native fileView only on conversation surfaces and use the spacious inline reader on global view.
    nativeFileSupported = Boolean(hostCapabilities.message || hostCapabilities.updateModelContext);
    return {
      hostContext: app.getHostContext(),
      hostCapabilities,
    };
  }

  async function callTool(name, args = {}) {
    return app.callServerTool({ name, arguments: args });
  }

  async function updateContext(label, text) {
    if (!connected || !hostCapabilities?.updateModelContext || !text) return false;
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
    if (!connected || !hostCapabilities?.message || !text) return null;
    const params = {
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
    if (!connected || !nativeFileSupported || !pathOrUri) return false;
    const uri = toFileUri(pathOrUri);
    if (!uri.startsWith('file://')) return false;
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
    if (!connected) return false;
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
    if (!connected || !hostCapabilities?.openLinks || !url) return false;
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
        const res = await app.callServerTool({
          name: 'app_copy_clipboard',
          arguments: { text },
        });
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
    connect,
    callTool,
    updateContext,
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
    get canUpdateContext() {
      return Boolean(hostCapabilities?.updateModelContext);
    },
    get canSendMessage() {
      return Boolean(hostCapabilities?.message);
    },
    get nativeFiles() {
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
