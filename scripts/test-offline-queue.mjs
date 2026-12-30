// Offline transaction queue checks (node scripts/test-offline-queue.mjs).
// Exercises the pure queue logic with an in-memory store: owner scoping,
// FIFO sync, conflict vs retry vs auth classification, idempotent
// enqueue and the payload whitelist (no token/extra field is persisted).
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const dir = mkdtempSync(join(process.cwd(), 'scripts', '.tmp-offline-queue-'));
try {
  const source = readFileSync(new URL('../src/utils/offlineQueue.ts', import.meta.url), 'utf8');
  writeFileSync(
    join(dir, 'offlineQueue.mjs'),
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText
  );
  const {
    classifySyncError,
    enqueueOfflineTransaction,
    entriesForOwner,
    isNetworkFailure,
    newClientId,
    sanitizeCreatePayload,
    syncOfflineQueue,
  } = await import(join(dir, 'offlineQueue.mjs'));

  const memoryStore = () => {
    const map = new Map();
    return {
      map,
      getAll: async () => [...map.values()],
      put: async (entry) => { map.set(entry.clientId, entry); },
      remove: async (clientId) => { map.delete(clientId); },
    };
  };
  const payload = (clientId, extra = {}) => ({
    householdId: 'hh-1',
    description: 'Mercado',
    amount: 42.5,
    categoryName: 'GROCERIES',
    accountId: 'acc-1',
    clientId,
    date: '2026-12-30',
    paid: true,
    ...extra,
  });
  const httpError = (status, message = `HTTP ${status}`) =>
    Object.assign(new Error(message), { status });

  // clientId is a UUID (backend idempotency key).
  assert.match(newClientId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  // Whitelist: tokens/unknown fields never reach the stored payload.
  const clean = sanitizeCreatePayload(payload('id-1', { token: 'secret', authorization: 'Bearer x', evil: 1 }));
  assert.equal('token' in clean, false);
  assert.equal('authorization' in clean, false);
  assert.equal('evil' in clean, false);
  assert.equal(clean.clientId, 'id-1');

  // Classification: 4xx = conflict, 401 = auth, 429/5xx/network = retry.
  assert.equal(classifySyncError(httpError(400)), 'conflict');
  assert.equal(classifySyncError(httpError(403)), 'conflict');
  assert.equal(classifySyncError(httpError(409)), 'conflict');
  assert.equal(classifySyncError(httpError(401)), 'auth');
  assert.equal(classifySyncError(httpError(429)), 'retry');
  assert.equal(classifySyncError(httpError(503)), 'retry');
  assert.equal(classifySyncError(Object.assign(new Error('Network error: x'), { name: 'NetworkError' })), 'retry');
  assert.equal(classifySyncError(new TypeError('Failed to fetch')), 'retry');
  assert.equal(isNetworkFailure(Object.assign(new Error('Network error: timeout'), { name: 'NetworkError' })), true);
  assert.equal(isNetworkFailure(httpError(400)), false);

  // Enqueue is idempotent per clientId and owner-scoped.
  const store = memoryStore();
  await enqueueOfflineTransaction(store, 'user-a', payload('a-1'));
  await enqueueOfflineTransaction(store, 'user-a', payload('a-1'));
  await enqueueOfflineTransaction(store, 'user-a', payload('a-2'));
  await enqueueOfflineTransaction(store, 'user-b', payload('b-1'));
  assert.equal(store.map.size, 3);
  assert.deepEqual(entriesForOwner(await store.getAll(), 'user-a').map((e) => e.clientId), ['a-1', 'a-2']);
  await assert.rejects(() => enqueueOfflineTransaction(store, '', payload('x-1')));

  // FIFO sync sends only the owner's entries, in order, and clears them.
  const sent = [];
  let summary = await syncOfflineQueue(store, 'user-a', async (p) => { sent.push(p.clientId); });
  assert.deepEqual(sent, ['a-1', 'a-2']);
  assert.deepEqual(summary, { sent: 2, conflicts: 0, remaining: 0, stopped: null });
  assert.equal(store.map.size, 1, "other owner's entry must stay untouched");

  // A 4xx becomes a visible conflict and does not block later entries;
  // conflicts are skipped on automatic sync and retried only manually.
  await enqueueOfflineTransaction(store, 'user-a', payload('a-3'));
  await enqueueOfflineTransaction(store, 'user-a', payload('a-4'));
  summary = await syncOfflineQueue(store, 'user-a', async (p) => {
    if (p.clientId === 'a-3') throw httpError(422, 'Conta não encontrada');
  });
  assert.deepEqual(summary, { sent: 1, conflicts: 1, remaining: 1, stopped: null });
  assert.equal(store.map.get('a-3').status, 'conflict');
  assert.equal(store.map.get('a-3').lastError, 'Conta não encontrada');

  let calls = 0;
  summary = await syncOfflineQueue(store, 'user-a', async () => { calls += 1; });
  assert.equal(calls, 0, 'automatic sync must skip conflicts');
  summary = await syncOfflineQueue(store, 'user-a', async () => { calls += 1; }, { includeConflicts: true });
  assert.equal(calls, 1, 'manual retry must include conflicts');
  assert.equal(summary.remaining, 0);

  // Network/5xx/401 stop the run, keep entries pending and preserve order.
  await enqueueOfflineTransaction(store, 'user-a', payload('a-5'));
  await enqueueOfflineTransaction(store, 'user-a', payload('a-6'));
  summary = await syncOfflineQueue(store, 'user-a', async () => { throw httpError(503); });
  assert.equal(summary.stopped, 'retry');
  assert.equal(summary.sent, 0);
  assert.equal(store.map.get('a-5').status, 'pending');
  assert.equal(store.map.get('a-5').attempts, 1);
  assert.equal(store.map.get('a-6').attempts, 0, 'later entries must not be attempted after a stop');

  summary = await syncOfflineQueue(store, 'user-a', async () => { throw httpError(401); });
  assert.equal(summary.stopped, 'auth');
  assert.equal(store.map.get('a-5').status, 'pending', '401 must never mark a conflict');

  // Replay after a lost response reuses the same clientId (idempotent).
  const replayed = [];
  summary = await syncOfflineQueue(store, 'user-a', async (p) => { replayed.push(p.clientId); });
  assert.deepEqual(replayed, ['a-5', 'a-6']);
  assert.equal(summary.remaining, 0);

  console.log('offline queue checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
