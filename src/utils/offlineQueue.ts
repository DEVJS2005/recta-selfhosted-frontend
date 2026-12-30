/**
 * Minimal offline queue for creating transactions.
 *
 * Scope and security invariants:
 * - Only the create-transaction payload the user just typed is persisted,
 *   in IndexedDB, whitelisted field by field. No auth token, no headers
 *   and no API response is ever stored here, and the service worker never
 *   caches authenticated API traffic (see public/sw.js): this queue is
 *   the single, explicit exception that holds user data on disk.
 * - Every entry is tagged with the owner (user id) that created it. Only
 *   that owner sees, syncs or discards it, so a queue left behind on a
 *   shared device is never sent under another account. Entries survive
 *   logout/session expiry on purpose (deleting them would silently lose
 *   financial records); they sync when the same user signs in again.
 * - `clientId` is the backend idempotency key: it is generated before the
 *   first send attempt and reused on every retry, so a request that
 *   reached the server but whose response was lost does not duplicate
 *   the transaction when the queue replays it.
 */

export interface CreateTransactionPayload {
  householdId?: string;
  description?: string;
  amount: number;
  categoryName: string;
  accountId?: string;
  clientId: string;
  date: string;
  paid?: boolean;
  isSplit?: boolean;
  splits?: Array<{ userId: string; amount: number }>;
  recurringTransactionId?: string;
  installmentId?: string;
  installmentNumber?: number;
  totalInstallments?: number;
  attachmentUrl?: string;
}

export type OfflineQueueStatus = 'pending' | 'conflict';

export interface OfflineQueueEntry {
  clientId: string;
  ownerId: string;
  payload: CreateTransactionPayload;
  status: OfflineQueueStatus;
  attempts: number;
  createdAt: number;
  updatedAt: number;
  /** Short, user-facing reason for the last failure (never a token/body). */
  lastError?: string;
}

export interface OfflineQueueStore {
  getAll: () => Promise<OfflineQueueEntry[]>;
  put: (entry: OfflineQueueEntry) => Promise<void>;
  remove: (clientId: string) => Promise<void>;
}

export const OFFLINE_QUEUE_MAX_ENTRIES = 100;
export const OFFLINE_QUEUE_CHANGED_EVENT = 'recta:offline-queue-changed';

const DB_NAME = 'recta-offline';
const DB_VERSION = 1;
const STORE_NAME = 'transaction-queue';

export function newClientId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  // Fallback for non-secure contexts without randomUUID.
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Whitelist copy of a create payload: anything not listed (tokens, extra
 * fields a caller may add later) never reaches IndexedDB.
 */
export function sanitizeCreatePayload(
  input: CreateTransactionPayload
): CreateTransactionPayload {
  const payload: CreateTransactionPayload = {
    amount: input.amount,
    categoryName: input.categoryName,
    clientId: input.clientId,
    date: input.date,
  };
  if (input.householdId) payload.householdId = input.householdId;
  if (input.description !== undefined) payload.description = input.description;
  if (input.accountId) payload.accountId = input.accountId;
  if (input.paid !== undefined) payload.paid = input.paid;
  if (input.isSplit !== undefined) payload.isSplit = input.isSplit;
  if (input.splits && input.splits.length > 0) {
    payload.splits = input.splits.map((split) => ({
      userId: split.userId,
      amount: split.amount,
    }));
  }
  if (input.recurringTransactionId) {
    payload.recurringTransactionId = input.recurringTransactionId;
  }
  if (input.installmentId) payload.installmentId = input.installmentId;
  if (input.installmentNumber !== undefined) {
    payload.installmentNumber = input.installmentNumber;
  }
  if (input.totalInstallments !== undefined) {
    payload.totalInstallments = input.totalInstallments;
  }
  if (input.attachmentUrl) payload.attachmentUrl = input.attachmentUrl;
  return payload;
}

function isEntry(value: unknown): value is OfflineQueueEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<OfflineQueueEntry>;
  return (
    typeof entry.clientId === 'string' &&
    typeof entry.ownerId === 'string' &&
    (entry.status === 'pending' || entry.status === 'conflict') &&
    typeof entry.createdAt === 'number' &&
    !!entry.payload &&
    typeof entry.payload === 'object' &&
    typeof entry.payload.amount === 'number' &&
    typeof entry.payload.categoryName === 'string' &&
    typeof entry.payload.date === 'string'
  );
}

/** Entries for one owner, oldest first (FIFO sync order). */
export function entriesForOwner(
  entries: OfflineQueueEntry[],
  ownerId: string
): OfflineQueueEntry[] {
  return entries
    .filter((entry) => isEntry(entry) && entry.ownerId === ownerId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export type SyncErrorKind = 'retry' | 'conflict' | 'auth';

/**
 * Decide what a failed send means for the entry:
 * - network failure / timeout / 5xx / 429: keep pending, stop the run
 *   (the server or the connection is the problem, order is preserved);
 * - 401: session is gone; keep pending and stop, never mark conflict;
 * - other 4xx (validation, permission, household/account gone): the
 *   server rejected this exact payload, replaying it unchanged will
 *   fail again, so it becomes a visible conflict for the user to
 *   retry manually or discard. It does not block later entries.
 */
export function classifySyncError(error: unknown): SyncErrorKind {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : NaN;
  if (Number.isFinite(status) && status > 0) {
    if (status === 401) return 'auth';
    if (status === 429 || status >= 500) return 'retry';
    if (status >= 400) return 'conflict';
    return 'retry';
  }
  // No HTTP status: NetworkError from the API client, a fetch TypeError,
  // or anything unknown. All are treated as "try again later"; the
  // clientId idempotency key makes a replay safe.
  return 'retry';
}

export function isNetworkFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  if (name === 'NetworkError') return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && message.includes('Network error');
}

const shortError = (error: unknown): string => {
  const message =
    error instanceof Error ? error.message : 'Falha ao sincronizar.';
  return message.slice(0, 200);
};

export interface SyncSummary {
  sent: number;
  conflicts: number;
  remaining: number;
  stopped: SyncErrorKind | null;
}

/**
 * Replay pending entries for one owner, oldest first. Conflict entries
 * are skipped unless `includeConflicts` is set (manual retry). A retry
 * or auth failure stops the run so ordering and the session are kept.
 */
export async function syncOfflineQueue(
  store: OfflineQueueStore,
  ownerId: string,
  send: (payload: CreateTransactionPayload) => Promise<void>,
  options: { includeConflicts?: boolean } = {}
): Promise<SyncSummary> {
  const entries = entriesForOwner(await store.getAll(), ownerId);
  const queue = entries.filter(
    (entry) => entry.status === 'pending' || options.includeConflicts
  );
  let sent = 0;
  let conflicts = 0;
  let stopped: SyncErrorKind | null = null;

  for (const entry of queue) {
    try {
      await send(sanitizeCreatePayload(entry.payload));
      await store.remove(entry.clientId);
      sent += 1;
    } catch (error) {
      const kind = classifySyncError(error);
      if (kind === 'conflict') {
        conflicts += 1;
        await store.put({
          ...entry,
          status: 'conflict',
          attempts: entry.attempts + 1,
          updatedAt: Date.now(),
          lastError: shortError(error),
        });
        continue;
      }
      await store.put({
        ...entry,
        status: 'pending',
        attempts: entry.attempts + 1,
        updatedAt: Date.now(),
        lastError: shortError(error),
      });
      stopped = kind;
      break;
    }
  }

  const remaining = entriesForOwner(await store.getAll(), ownerId).length;
  return { sent, conflicts, remaining, stopped };
}

export async function enqueueOfflineTransaction(
  store: OfflineQueueStore,
  ownerId: string,
  payload: CreateTransactionPayload
): Promise<OfflineQueueEntry> {
  if (!ownerId) throw new Error('Usuário não identificado para a fila offline.');
  const clean = sanitizeCreatePayload(payload);
  if (JSON.stringify(clean).length > 64 * 1024) {
    throw new Error('Transação grande demais para a fila offline.');
  }
  const existing = entriesForOwner(await store.getAll(), ownerId);
  const duplicate = existing.find((entry) => entry.clientId === clean.clientId);
  if (duplicate) return duplicate;
  if (existing.length >= OFFLINE_QUEUE_MAX_ENTRIES) {
    throw new Error(
      `Fila offline cheia (${OFFLINE_QUEUE_MAX_ENTRIES} transações). Conecte-se para sincronizar antes de lançar novas.`
    );
  }
  const now = Date.now();
  const entry: OfflineQueueEntry = {
    clientId: clean.clientId,
    ownerId,
    payload: clean,
    status: 'pending',
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
  await store.put(entry);
  return entry;
}

// ---------------------------------------------------------------------------
// IndexedDB store + change notifications (browser only; the pure logic
// above is what scripts/test-offline-queue.mjs exercises in Node).
// ---------------------------------------------------------------------------

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB indisponível neste navegador.'));
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'clientId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Falha ao abrir a fila offline.'));
      };
    });
  }
  return dbPromise;
}

function runRequest<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, mode);
        const request = run(transaction.objectStore(STORE_NAME));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error || new Error('Falha na fila offline.'));
        transaction.onerror = () =>
          reject(transaction.error || new Error('Falha na fila offline.'));
      })
  );
}

export const indexedDbQueueStore: OfflineQueueStore = {
  getAll: async () => {
    const all = await runRequest<OfflineQueueEntry[]>('readonly', (store) =>
      store.getAll() as IDBRequest<OfflineQueueEntry[]>
    );
    return Array.isArray(all) ? all.filter(isEntry) : [];
  },
  put: async (entry) => {
    await runRequest('readwrite', (store) => store.put(entry));
  },
  remove: async (clientId) => {
    await runRequest('readwrite', (store) => store.delete(clientId));
  },
};

type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (channel) return channel;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('recta-offline-queue');
      channel.onmessage = () => notifyLocal();
    }
  } catch {
    channel = null;
  }
  return channel;
}

function notifyLocal(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // A broken listener must not break queue writes.
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_CHANGED_EVENT));
  }
}

export function subscribeOfflineQueue(listener: Listener): () => void {
  listeners.add(listener);
  getChannel();
  return () => {
    listeners.delete(listener);
  };
}

export function notifyOfflineQueueChanged(): void {
  notifyLocal();
  try {
    getChannel()?.postMessage({ type: 'changed' });
  } catch {
    // Cross-tab notification is best-effort.
  }
}

export async function listOfflineQueue(
  ownerId: string
): Promise<OfflineQueueEntry[]> {
  return entriesForOwner(await indexedDbQueueStore.getAll(), ownerId);
}

export async function queueTransactionOffline(
  ownerId: string,
  payload: CreateTransactionPayload
): Promise<OfflineQueueEntry> {
  const entry = await enqueueOfflineTransaction(
    indexedDbQueueStore,
    ownerId,
    payload
  );
  notifyOfflineQueueChanged();
  return entry;
}

export async function discardOfflineEntry(
  ownerId: string,
  clientId: string
): Promise<void> {
  const entries = await listOfflineQueue(ownerId);
  if (!entries.some((entry) => entry.clientId === clientId)) return;
  await indexedDbQueueStore.remove(clientId);
  notifyOfflineQueueChanged();
}

const syncInFlight = new Map<string, Promise<SyncSummary>>();

/**
 * Single-flight sync for the browser, per owner: concurrent triggers
 * (online event, mount, manual retry) share one run instead of racing
 * the same entries, and one user's run never stands in for another's.
 */
export function syncOfflineQueueNow(
  ownerId: string,
  send: (payload: CreateTransactionPayload) => Promise<void>,
  options: { includeConflicts?: boolean } = {}
): Promise<SyncSummary> {
  const existing = syncInFlight.get(ownerId);
  if (existing) return existing;
  const run = syncOfflineQueue(indexedDbQueueStore, ownerId, send, options)
    .then((summary) => {
      notifyOfflineQueueChanged();
      return summary;
    })
    .finally(() => {
      syncInFlight.delete(ownerId);
    });
  syncInFlight.set(ownerId, run);
  return run;
}
