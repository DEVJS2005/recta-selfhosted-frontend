import { CategoryType } from '../lib/enums';

export const ZERO_BALANCE_CATEGORY_NAME = 'Zerar saldo';

export interface ZeroBalanceAdjustment {
  type: CategoryType;
  amount: number;
  balance: number;
}

export interface ZeroBalanceCategory {
  id: string;
  name: string;
  type?: CategoryType | string;
  isSystem?: boolean;
}

const roundCents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Adjustment that brings an account balance to zero: a positive balance is
 * offset by a paid expense, a negative one by paid income. Null when the
 * balance is already zero (to the cent) or not a finite number.
 */
export function zeroBalanceAdjustment(balance: number): ZeroBalanceAdjustment | null {
  if (!Number.isFinite(balance)) return null;
  const rounded = roundCents(balance);
  if (rounded === 0) return null;
  return {
    type: rounded > 0 ? CategoryType.EXPENSE : CategoryType.INCOME,
    amount: Math.abs(rounded),
    balance: rounded,
  };
}

export type ZeroBalanceAccountStatus = 'ready' | 'already-zero' | 'allocated';

export interface ZeroBalanceAccountOption<T> {
  account: T;
  id: string;
  name: string;
  balance: number;
  allocatedBalance: number;
  status: ZeroBalanceAccountStatus;
}

/**
 * Accounts offered by the dashboard picker: credit cards and id-less rows are
 * excluded; zero or allocated balances stay visible but disabled, mirroring
 * the guards in the confirmation flow.
 */
export function zeroBalanceAccountOptions<T>(
  accounts: Array<{
    account: T;
    id?: string;
    name: string;
    type?: string;
    balance: number;
    allocatedBalance?: number;
  }>
): Array<ZeroBalanceAccountOption<T>> {
  return accounts
    .filter((entry) => entry.id && entry.type !== 'CREDIT')
    .map((entry) => {
      const allocatedBalance = entry.allocatedBalance ?? 0;
      const adjustment = zeroBalanceAdjustment(entry.balance);
      return {
        account: entry.account,
        id: entry.id as string,
        name: entry.name,
        balance: adjustment?.balance ?? 0,
        allocatedBalance,
        status: !adjustment
          ? ('already-zero' as const)
          : allocatedBalance > 0
            ? ('allocated' as const)
            : ('ready' as const),
      };
    });
}

/** Existing custom "Zerar saldo" category for the adjustment type, if any. */
export function findZeroBalanceCategory(
  categories: ZeroBalanceCategory[] | undefined,
  type: CategoryType
): ZeroBalanceCategory | undefined {
  return categories?.find(
    (category) =>
      !category.isSystem &&
      category.type === type &&
      isZeroBalanceCategoryName(category.name)
  );
}

/** Case/accent/space-insensitive comparison for the adjustment category. */
export function normalizeZeroBalanceName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();
}

export function isZeroBalanceCategoryName(
  value: string | null | undefined,
  categories?: ZeroBalanceCategory[]
): boolean {
  if (!value) return false;
  if (normalizeZeroBalanceName(value) === normalizeZeroBalanceName(ZERO_BALANCE_CATEGORY_NAME)) {
    return true;
  }
  if (!value.startsWith('CUSTOM:')) return false;
  const id = value.slice('CUSTOM:'.length);
  const category = categories?.find((item) => item.id === id);
  return !!category && !category.isSystem && isZeroBalanceCategoryName(category.name);
}

export function isZeroBalanceTransaction(
  transaction: { category?: string | null; categoryName?: string | null },
  categories?: ZeroBalanceCategory[]
): boolean {
  return (
    isZeroBalanceCategoryName(transaction.category, categories) ||
    isZeroBalanceCategoryName(transaction.categoryName, categories)
  );
}

/** Totals carried by zero-balance rows in category aggregates (widget defense). */
export function zeroBalanceCategoryTotals(
  categoryData: Array<{ name: string; receita?: number; despesa?: number }> | undefined,
  categories?: ZeroBalanceCategory[]
): { income: number; expense: number } {
  return (categoryData ?? []).reduce(
    (totals, row) => {
      if (!isZeroBalanceCategoryName(row.name, categories)) return totals;
      return {
        income: totals.income + (row.receita || 0),
        expense: totals.expense + (row.despesa || 0),
      };
    },
    { income: 0, expense: 0 }
  );
}
