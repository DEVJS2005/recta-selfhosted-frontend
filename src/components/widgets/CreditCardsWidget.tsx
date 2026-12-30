import { useMemo } from 'react';
import { useTransactions } from '../../context/TransactionsContext';
import { useCurrency } from '../../context/CurrencyContext';
import { useI18n } from '../../context/I18nContext';
import { formatCurrency } from '../../utils/format';
import { format } from 'date-fns';
import { CreditCard, Calendar } from 'lucide-react';
import { AccountType } from '../../lib/enums';
import { BankLogo, bankBrandFor } from '../ui/BankLogo';
import { getCreditCardUsage } from '../../utils/accountBalance';
import {
  dueDateInSelectedMonth,
  invoiceDebt,
  invoiceMonthKeyForDueMonth,
} from '../../utils/creditCardInvoice';
import { useCreditCardInvoiceTotals } from '../../hooks/api/useTransactions';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';

interface CreditCardsWidgetProps {
  /** Dashboard month: the month each invoice shown here falls due in. */
  selectedMonth: Date;
  blurNumbers?: boolean;
}

export const CreditCardsWidget = ({ selectedMonth, blurNumbers = false }: CreditCardsWidgetProps) => {
  const { accounts } = useTransactions();
  const { baseCurrency } = useCurrency();
  const { t } = useI18n();
  const { householdId } = useDefaultHousehold();

  const creditCards = useMemo(
    () => accounts.filter((account) => account.type === AccountType.CREDIT),
    [accounts]
  );

  // The invoice due in the selected month, per card: cards closing after
  // their due day close in the previous month (see creditCardInvoice).
  const invoices = useCreditCardInvoiceTotals(
    creditCards
      .map((account) => ({
        accountId: account.id || '',
        month: invoiceMonthKeyForDueMonth(selectedMonth, account),
      }))
      .filter((request) => request.accountId),
    householdId
  );

  const creditCardsInfo = useMemo(() => {
    return creditCards.map((account) => {
      const invoice = invoices[account.id || ''];
      const debt = invoiceDebt(invoice);
      // Limit usage is the card's real current usage, independent of the
      // selected month; only the invoice debt follows the month.
      const { limit: creditLimit, used: usedLimit, available: availableLimit, usagePercent } =
        getCreditCardUsage(account);

      return {
        account,
        currentDebt: debt.totalWithProjected,
        invoiceTotal: debt.invoiceTotal,
        projectedTotal: debt.projectedTotal,
        hasProjected: debt.hasProjected,
        invoiceLoading: !!invoice?.isLoading,
        invoiceError: !!invoice?.isError,
        creditLimit,
        usedLimit,
        availableLimit,
        nextDueDate: dueDateInSelectedMonth(selectedMonth, account),
        usagePercentage: usagePercent,
      };
    });
  }, [creditCards, invoices, selectedMonth]);

  if (creditCardsInfo.length === 0) {
    return (
      <div className="surface-card p-4 sm:p-6 flex flex-col">
        <h2 className="card-title mb-3 sm:mb-4">
          {t.creditCards}
        </h2>
        <div className="py-6 text-center text-sm text-content-tertiary">
          {t.noCreditCardsRegistered}
        </div>
      </div>
    );
  }

  return (
    <div className="surface-card p-4 sm:p-6 flex flex-col">
      <h2 className="card-title mb-3 sm:mb-4">
        {t.creditCards}
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 auto-cols-max">
      {creditCardsInfo.map((cardInfo) => {
        const {
          account,
          currentDebt,
          invoiceTotal,
          projectedTotal,
          hasProjected,
          invoiceLoading,
          invoiceError,
          availableLimit,
          creditLimit,
          usedLimit,
          nextDueDate,
          usagePercentage,
        } = cardInfo;
        const isNearLimit = usagePercentage > 80;
        const isOverLimit = usagePercentage >= 100;

        return (
          <div
            key={account.id}
            className="rounded-xl bg-surface-sunken/70 p-4 border-s-4"
            style={{
              borderLeftColor: isOverLimit
                ? '#F04438'
                : isNearLimit
                ? '#F79009'
                : account.color || '#5B3DF5',
            }}
          >
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <div className="flex items-center min-w-0 flex-1">
                {bankBrandFor(account.name) ? (
                  <BankLogo accountName={account.name} className="flex-shrink-0" />
                ) : (
                  <div
                    className="p-1.5 sm:p-2 rounded-lg flex-shrink-0"
                    style={{
                      backgroundColor: `${account.color || '#5B3DF5'}20`,
                      color: account.color || '#5B3DF5',
                    }}
                  >
                    <CreditCard className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                )}
                <div className="ms-2 min-w-0 flex-1">
                  <h3 className="font-semibold text-content text-[15px] truncate">
                    {account.name}
                  </h3>
                  {nextDueDate && (
                    <div className="flex items-center text-xs font-medium text-content-tertiary mt-0.5">
                      <Calendar className="h-3 w-3 me-1 flex-shrink-0" />
                      <span className="truncate">{t.date}: {format(nextDueDate, 'dd/MM/yyyy')}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-3 sm:space-y-4">
              <div>
                <div className="flex justify-between items-center mb-1">
                  <span className="text-xs font-medium text-content-tertiary">{t.currentDebt}</span>
                  <span
                    className={`font-rounded text-[15px] font-semibold tabular-nums ${
                      currentDebt > 0 ? 'text-negative' : 'text-positive'
                    } ${blurNumbers ? 'demo-blur' : ''}`}
                  >
                    {invoiceLoading || invoiceError
                      ? '—'
                      : currentDebt > 0
                      ? formatCurrency(currentDebt, baseCurrency)
                      : t.noDebt}
                  </span>
                </div>
                {!invoiceLoading && !invoiceError && hasProjected && (
                  <div
                    className={`text-xs font-medium text-content-tertiary mt-1 ${blurNumbers ? 'demo-blur' : ''}`}
                  >
                    {t.invoice}: {formatCurrency(invoiceTotal, baseCurrency)} · {t.projected}:{' '}
                    {formatCurrency(projectedTotal, baseCurrency)}
                  </div>
                )}
              </div>

              {creditLimit > 0 && (
                <>
                  <div>
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-xs font-medium text-content-tertiary">{t.availableLimit}</span>
                      <span
                        className={`font-rounded text-[15px] font-semibold tabular-nums ${
                          availableLimit < creditLimit * 0.1
                            ? 'text-negative'
                            : availableLimit < creditLimit * 0.3
                            ? 'text-warning'
                            : 'text-positive'
                        } ${blurNumbers ? 'demo-blur' : ''}`}
                      >
                        {formatCurrency(availableLimit, baseCurrency)}
                      </span>
                    </div>
                    <div className="w-full bg-line rounded-full h-1.5">
                      <div
                        className={`h-1.5 rounded-full transition-all ${
                          usagePercentage >= 100
                            ? 'bg-negative'
                            : usagePercentage > 80
                            ? 'bg-[#F79009]'
                            : 'bg-positive'
                        }`}
                        style={{
                          width: `${Math.min(usagePercentage, 100)}%`,
                        }}
                      />
                    </div>
                    <div className={`flex justify-between text-xs font-medium text-content-tertiary mt-2 ${blurNumbers ? 'demo-blur' : ''}`}>
                      <span>
                        {formatCurrency(usedLimit, baseCurrency)} {t.of}{' '}
                        {formatCurrency(creditLimit, baseCurrency)}
                      </span>
                      <span>
                        {usagePercentage.toFixed(1)}% {t.used}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
};


