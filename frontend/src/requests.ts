// Share only concurrent reads. Never retain a resolved result across a write,
// a lease change or a workspace switch.
const reads = new Set([
  'context_budget',
  'explore_state',
  'chat_list',
  'published_files',
  'explore_read',
  'conclusion_read',
  'monitor_frame',
  'list_experiments',
  'workspace_status',
]);
const pending = new Map<string, Promise<unknown>>();
let owner: object | undefined;
export function clearRequests() {
  pending.clear();
}
export function requestOnce<T>(
  workspace: object,
  name: string,
  params: unknown,
  send: () => Promise<T>,
): Promise<T> {
  if (workspace !== owner || !reads.has(name)) {
    pending.clear();
    owner = workspace;
  }
  if (!reads.has(name))
    return send().finally(() => {
      if (owner === workspace) pending.clear();
    });
  const key = JSON.stringify([name, params]);
  const found = pending.get(key);
  if (found) return found as Promise<T>;
  const result = send().finally(() => {
    if (pending.get(key) === result) pending.delete(key);
  });
  pending.set(key, result);
  return result;
}
