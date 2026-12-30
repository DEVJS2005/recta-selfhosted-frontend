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
  type: CategoryType | string;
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
      category.name.trim().toLocaleLowerCase() ===
        ZERO_BALANCE_CATEGORY_NAME.toLocaleLowerCase()
  );
}
