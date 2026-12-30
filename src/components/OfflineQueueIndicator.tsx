import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CloudOff, RefreshCw, Trash2, WifiOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCurrency } from '../context/CurrencyContext';
import { useI18n } from '../context/I18nContext';
import { useToastContext } from '../context/ToastContext';
import { apiClient } from '../utils/api';
import { formatCurrency } from '../utils/format';
import {
  discardOfflineEntry,
  listOfflineQueue,
  subscribeOfflineQueue,
  syncOfflineQueueNow,
  type OfflineQueueEntry,
} from '../utils/offlineQueue';

/**
 * Header indicator + sync driver for the offline transaction queue.
 * Mounted in the authenticated Layout: syncs on mount, when the browser
 * comes back online and when the tab becomes visible again. Only the
 * current user's entries are listed or sent (see offlineQueue.ts).
 */
export const OfflineQueueIndicator = () => {
  const { currentUser } = useAuth();
  const { baseCurrency } = useCurrency();
  const { t } = useI18n();
  const translations = t as unknown as Record<string, string>;
  const toast = useToastContext();
  const queryClient = useQueryClient();
  const [entries, setEntries] = useState<OfflineQueueEntry[]>([]);
  const [online, setOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [open, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const ownerId = currentUser?.uid || currentUser?.id || '';
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const refresh = useCallback(async () => {
    if (!ownerId) {
      setEntries([]);
      return;
    }
    try {
      setEntries(await listOfflineQueue(ownerId));
    } catch {
      // IndexedDB unavailable (private mode etc.): nothing to show, and
      // creating offline will surface its own error at enqueue time.
      setEntries([]);
    }
  }, [ownerId]);

  const sync = useCallback(
    async (includeConflicts = false) => {
      if (!ownerId || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return;
      }
      setSyncing(true);
      try {
        const summary = await syncOfflineQueueNow(
          ownerId,
          async (payload) => {
            await apiClient.post('/transactions', payload);
          },
          { includeConflicts }
        );
        if (summary.sent > 0) {
          queryClient.invalidateQueries({ queryKey: ['transactions'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          queryClient.invalidateQueries({ queryKey: ['accounts'] });
          queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
          toastRef.current.success(
            (
              translations.offlineQueueSynced ||
              '{count} transação(ões) offline sincronizada(s).'
            ).replace('{count}', String(summary.sent))
          );
        }
        if (summary.conflicts > 0) {
          toastRef.current.warning(
            translations.offlineQueueConflictToast ||
              'Uma transação offline foi recusada pelo servidor. Verifique a fila no topo da tela.'
          );
        }
      } catch {
        // Queue read/write failure: entries stay put for the next trigger.
      } finally {
        setSyncing(false);
        void refresh();
      }
    },
    [ownerId, queryClient, refresh, translations]
  );

  useEffect(() => {
    void refresh();
    const unsubscribe = subscribeOfflineQueue(() => void refresh());
    return unsubscribe;
  }, [refresh]);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      void sync();
    };
    const handleOffline = () => setOnline(false);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    // First mount with pending entries (e.g. reopened the installed PWA).
    void sync();
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [sync]);

  const pending = entries.filter((entry) => entry.status === 'pending');
  const conflicts = entries.filter((entry) => entry.status === 'conflict');

  if (!ownerId || (entries.length === 0 && online)) return null;

  const label =
    conflicts.length > 0
      ? (
          translations.offlineQueueConflictLabel ||
          '{count} em conflito'
        ).replace('{count}', String(conflicts.length))
      : pending.length > 0
        ? (
            translations.offlineQueuePendingLabel || '{count} pendente(s)'
          ).replace('{count}', String(pending.length))
        : translations.offlineLabel || 'Offline';

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
          conflicts.length > 0
            ? 'bg-negative-soft text-negative-on-soft'
            : 'bg-warning/10 text-yellow-700 dark:text-yellow-400'
        }`}
      >
        {conflicts.length > 0 ? (
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        ) : online ? (
          <CloudOff className="h-4 w-4" aria-hidden="true" />
        ) : (
          <WifiOff className="h-4 w-4" aria-hidden="true" />
        )}
        <span className="hidden sm:inline">{label}</span>
        <span className="sm:hidden">{entries.length || ''}</span>
      </button>

      {open && (
        <div className="absolute end-0 top-full z-50 mt-2 w-[min(92vw,360px)] rounded-xl border border-line-subtle bg-surface-elevated p-3 shadow-floating">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-content">
              {translations.offlineQueueTitle || 'Fila offline'}
            </p>
            <button
              type="button"
              onClick={() => void sync(true)}
              disabled={syncing || !online || entries.length === 0}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {translations.offlineQueueSyncNow || 'Sincronizar agora'}
            </button>
          </div>

          {!online && (
            <p className="mb-2 text-xs text-content-secondary">
              {translations.offlineQueueOfflineHint ||
                'Sem conexão: as transações serão enviadas automaticamente quando a internet voltar.'}
            </p>
          )}

          {entries.length === 0 ? (
            <p className="text-xs text-content-secondary">
              {translations.offlineQueueEmpty || 'Nenhuma transação aguardando envio.'}
            </p>
          ) : (
            <ul className="max-h-72 space-y-2 overflow-y-auto">
              {entries.map((entry) => (
                <li
                  key={entry.clientId}
                  className="rounded-lg border border-line-subtle bg-surface p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-content">
                        {entry.payload.description || entry.payload.categoryName}
                      </p>
                      <p className="text-xs text-content-tertiary">
                        {entry.payload.date} ·{' '}
                        {formatCurrency(entry.payload.amount, baseCurrency)}
                      </p>
                    </div>
                    <span
                      className={`flex-shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        entry.status === 'conflict'
                          ? 'bg-negative-soft text-negative-on-soft'
                          : 'bg-warning/10 text-yellow-700 dark:text-yellow-400'
                      }`}
                    >
                      {entry.status === 'conflict'
                        ? translations.offlineQueueConflictBadge || 'Conflito'
                        : translations.offlineQueuePendingBadge || 'Pendente'}
                    </span>
                  </div>
                  {entry.status === 'conflict' && entry.lastError && (
                    <p className="mt-1 text-xs text-negative-on-soft">
                      {entry.lastError}
                    </p>
                  )}
                  {entry.status === 'conflict' && (
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          void discardOfflineEntry(ownerId, entry.clientId).then(
                            refresh
                          )
                        }
                        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-negative-on-soft hover:bg-negative-soft"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {translations.offlineQueueDiscard || 'Descartar'}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
