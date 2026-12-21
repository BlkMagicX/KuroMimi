/**
 * KuroMimi Sidecar Web UI host for Antigravity.
 *
 * Uses Antigravity's native sidecar_sdk so /preload.js injects window.sidecar
 * (enabling window.sidecar.ui.toggleConversation(conversationId) for instant
 * Split-View / direct conversation jumping and window.sidecar.ui.toggleAuxPane
 * for native side-pane file previews), while delegating all RPC and HTML
 * assembly to a persistent Rust process running inside the sidecar environment.
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const binary = join(__dirname, '../..', process.platform === 'win32' ? 'kuromimi-mcp.exe' : 'kuromimi-mcp');

let workerProc = null;
let nextReqId = 1;
const pending = new Map();

function rejectAllPending(reason) {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
  }
  pending.clear();
}

function ensureWorker() {
  if (workerProc && workerProc.exitCode === null && !workerProc.killed) {
    return workerProc;
  }
  const child = spawn(binary, ['--sidecar'], {
    cwd: __dirname,
    env: process.env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  workerProc = child;

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (!msg.error) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error?.message || 'Worker RPC failed'));
    }
  });

  const onExit = (code, signal) => {
    if (workerProc === child) workerProc = null;
    rl.close();
    rejectAllPending(`KuroMimi worker exited (${code ?? signal ?? 'unknown'})`);
  };
  child.on('exit', onExit);
  child.on('error', (err) => {
    if (workerProc === child) workerProc = null;
    rl.close();
    rejectAllPending(err?.message || 'Failed to spawn KuroMimi Rust process');
  });
  return child;
}

function callWorker(op, params = {}, timeoutMs = 390000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = ensureWorker();
    } catch (err) {
      reject(err);
      return;
    }
    const id = nextReqId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('KuroMimi 操作超时，请稍后重试。'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(JSON.stringify({ id, jsonrpc: '2.0', method: op === 'html' ? 'sidecar/html' : 'tools/call', params }) + '\n');
    } catch (err) {
      pending.delete(id);
      clearTimeout(timer);
      reject(err);
    }
  });
}

// Pre-warm the native bridge immediately on sidecar startup.
ensureWorker();

const app = new SidecarApp();

for (const [route, moduleName] of [
  ['/', 'Explore'],
  ['/monitor', 'Monitor'],
  ['/sync', 'Sync'],
]) {
  app.page(route, async () => {
    return await callWorker('html', { module: moduleName }, 30000);
  });
}

app.api(
  '/api/rpc',
  async (data) => {
    if (!data || typeof data !== 'object' || typeof data.name !== 'string') {
      return new Response(JSON.stringify({ isError: true, content: [{ type: 'text', text: 'Invalid RPC payload' }] }), {
        status: 400,
        contentType: 'application/json',
      });
    }
    try {
      return await callWorker('invoke', {
        name: data.name,
        arguments: data.arguments && typeof data.arguments === 'object' ? data.arguments : {},
        _meta: data._meta && typeof data._meta === 'object' ? data._meta : {},
      });
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: String(err?.message || err || 'RPC failed').slice(0, 500) }],
      };
    }
  },
  'POST',
);

app.api('/api/health', () => ({ ok: true }), 'GET');

app.run();
