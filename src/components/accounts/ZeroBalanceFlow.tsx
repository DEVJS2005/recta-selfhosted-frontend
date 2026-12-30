import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Scale, X } from 'lucide-react';
import ConfirmModal from '../ConfirmModal';
import { useCurrency } from '../../context/CurrencyContext';
import { useI18n } from '../../context/I18nContext';
import { useToastContext } from '../../context/ToastContext';
import { useCategories, useCreateCategory } from '../../hooks/api/useCategories';
import { useCreateTransaction } from '../../hooks/api/useTransactions';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';
import { CUSTOM_CATEGORY_PREFIX } from '../../lib/enums';
import type { Account } from '../../types';
import { getAccountBalance } from '../../utils/accountBalance';
import { formatCurrency, formatDateForAPI } from '../../utils/format';
import {
  ZERO_BALANCE_CATEGORY_NAME,
  findZeroBalanceCategory,
  zeroBalanceAccountOptions,
  zeroBalanceAdjustment,
} from '../../utils/zeroBalance';

interface ZeroBalanceSnapshot {
  accountId: string;
  accountName: string;
  balance: number;
  clientId: string;
}

/**
 * Shared "Zerar saldo" flow used by Accounts and Dashboard: snapshot the
 * account balance, confirm, then create one paid adjustment in the custom
 * "Zerar saldo" category. The snapshot clientId makes a retry of the same
 * confirmation idempotent on the backend.
 */
export function useZeroBalanceFlow() {
  const { baseCurrency } = useCurrency();
  const { t } = useI18n();
  const translations = t as unknown as Record<string, string>;
  const toast = useToastContext();
  const { householdId } = useDefaultHousehold();
  const createTransactionMutation = useCreateTransaction();
  const createCategoryMutation = useCreateCategory();
  const { data: allCategories, refetch: refetchCategories } = useCategories({
    householdId: householdId ?? undefined,
  });
  const [snapshot, setSnapshot] = useState<ZeroBalanceSnapshot | null>(null);
  const [isZeroing, setIsZeroing] = useState(false);
  const zeroingRef = useRef(false);

  const requestZeroBalance = useCallback(
    (account: Account | null | undefined) => {
      if (!account?.id || zeroingRef.current) return;
      const balances = getAccountBalance(account);
      const adjustment = zeroBalanceAdjustment(balances.totalBalance);
      if (!adjustment) {
        toast.info(
          translations.zeroBalanceAlreadyZero || 'O saldo desta conta já está zerado.'
        );
        return;
      }
      if (balances.allocatedBalance > 0) {
        toast.warning(
          translations.zeroBalanceAllocated ||
            'Desaloque o saldo do cartão antes de zerar: o valor alocado não entra no ajuste.'
        );
        return;
      }
      setSnapshot({
        accountId: account.id,
        accountName: account.name,
        balance: adjustment.balance,
        clientId: crypto.randomUUID(),
      });
    },
    [toast, translations]
  );

  const confirmZeroBalance = useCallback(async () => {
    if (!snapshot || zeroingRef.current) return;
    const adjustment = zeroBalanceAdjustment(snapshot.balance);
    if (!adjustment) {
      setSnapshot(null);
      return;
    }
    zeroingRef.current = true;
    setIsZeroing(true);
    try {
      let category = findZeroBalanceCategory(allCategories, adjustment.type);
      if (!category) {
        const fresh = await refetchCategories();
        category = findZeroBalanceCategory(fresh.data, adjustment.type);
      }
      if (!category) {
        category = await createCategoryMutation.mutateAsync({
          ...(householdId && { householdId }),
          name: ZERO_BALANCE_CATEGORY_NAME,
          type: adjustment.type,
        });
      }
      const created = await createTransactionMutation.mutateAsync({
        ...(householdId && { householdId }),
        description: ZERO_BALANCE_CATEGORY_NAME,
        amount: adjustment.amount,
        categoryName: `${CUSTOM_CATEGORY_PREFIX}${category.id}`,
        accountId: snapshot.accountId,
        date: formatDateForAPI(new Date()),
        paid: true,
        clientId: snapshot.clientId,
      });
      setSnapshot(null);
      if (created.queued) {
        // Adjustment is in the offline queue with the snapshot clientId;
        // it applies on sync and a manual retry would dedupe anyway.
        toast.warning(
          translations.offlineTransactionQueued ||
            'Sem conexão: transação salva na fila offline e será enviada automaticamente.'
        );
      } else {
        toast.success(translations.zeroBalanceDone || 'Saldo zerado.');
      }
    } catch {
      // Keep the snapshot (and its clientId) so confirming again retries the
      // same adjustment instead of creating a second one.
      toast.error(
        translations.zeroBalanceError ||
          'Não foi possível zerar o saldo. Tente novamente.'
      );
    } finally {
      zeroingRef.current = false;
      setIsZeroing(false);
    }
  }, [
    allCategories,
    createCategoryMutation,
    createTransactionMutation,
    householdId,
    refetchCategories,
    snapshot,
    toast,
    translations,
  ]);

  const zeroBalanceModal = (
    <ConfirmModal
      isOpen={snapshot !== null}
      onClose={() => {
        if (!zeroingRef.current) setSnapshot(null);
      }}
      onConfirm={confirmZeroBalance}
      title={translations.zeroBalance || 'Zerar saldo'}
      message={
        snapshot
          ? `${snapshot.accountName}: saldo atual de ${formatCurrency(snapshot.balance, baseCurrency)}. ` +
            `Será criado um lançamento de ${snapshot.balance > 0 ? 'despesa' : 'receita'} paga de ${formatCurrency(Math.abs(snapshot.balance), baseCurrency)} ` +
            `na categoria "${ZERO_BALANCE_CATEGORY_NAME}", deixando o saldo em ${formatCurrency(0, baseCurrency)}.`
          : ''
      }
      confirmText={translations.zeroBalance || 'Zerar saldo'}
      variant="warning"
      isLoading={isZeroing}
      closeOnConfirm={false}
    />
  );

  return { requestZeroBalance, isZeroing, zeroBalanceModal };
}

interface ZeroBalanceAccountPickerProps {
  isOpen: boolean;
  accounts: Account[];
  onClose: () => void;
  onSelect: (account: Account) => void;
}

/** Dashboard entry point: pick which non-credit account to zero. */
export function ZeroBalanceAccountPicker({
  isOpen,
  accounts,
  onClose,
  onSelect,
}: ZeroBalanceAccountPickerProps) {
  const { baseCurrency } = useCurrency();
  const { t } = useI18n();
  const translations = t as unknown as Record<string, string>;

  if (!isOpen) return null;

  const options = zeroBalanceAccountOptions(
    accounts.map((account) => {
      const balances = getAccountBalance(account);
      return {
        account,
        id: account.id,
        name: account.name,
        type: account.type,
        balance: balances.totalBalance,
        allocatedBalance: balances.allocatedBalance,
      };
    })
  );

  return createPortal(
    <div className="fixed inset-0 z-[70] overflow-y-auto">
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-[2px] animate-modal-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="flex min-h-full items-end sm:items-center justify-center sm:p-4">
        <div
          className="relative w-full sm:w-96 max-w-md p-6 bg-surface-elevated rounded-t-[28px] sm:rounded-2xl shadow-floating ring-1 ring-line-subtle animate-modal-panel"
          role="dialog"
          aria-modal="true"
          aria-label={translations.zeroBalance || 'Zerar saldo'}
        >
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center">
              <Scale className="h-5 w-5 text-yellow-500 me-3" aria-hidden="true" />
              <h3 className="font-rounded text-lg font-semibold text-content">
                {translations.zeroBalance || 'Zerar saldo'}
              </h3>
            </div>
            <button
              onClick={onClose}
              aria-label="Fechar modal"
              className="text-content-tertiary hover:opacity-70 transition-opacity p-1"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <p className="text-sm font-light text-content-secondary leading-relaxed mb-4">
            {translations.zeroBalanceSelectAccount ||
              'Escolha a conta. Você confirma o valor antes de qualquer lançamento.'}
          </p>

          {options.length === 0 ? (
            <p className="text-sm text-content-secondary py-4">
              {translations.zeroBalanceNoAccounts ||
                'Nenhuma conta disponível para zerar o saldo.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {options.map((option) => {
                const disabled = option.status !== 'ready';
                const hint =
                  option.status === 'already-zero'
                    ? translations.zeroBalanceAlreadyZero || 'Saldo já zerado'
                    : option.status === 'allocated'
                      ? translations.zeroBalanceAllocatedShort ||
                        'Desaloque o saldo do cartão antes'
                      : null;
                return (
                  <li key={option.id}>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        onClose();
                        onSelect(option.account);
                      }}
                      className="w-full flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-elevated px-4 py-3 text-left transition-colors hover:bg-surface-sunken disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-content">
                          {option.name}
                        </span>
                        {hint && (
                          <span className="block text-xs text-content-secondary">
                            {hint}
                          </span>
                        )}
                      </span>
                      <span className="text-sm font-semibold text-content whitespace-nowrap">
                        {formatCurrency(option.balance, baseCurrency)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex justify-end mt-6">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center justify-center gap-2 h-11 px-5 text-[15px] font-semibold rounded-lg transition-colors bg-surface-elevated text-content border border-line hover:bg-surface-sunken"
            >
              {t.cancel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
