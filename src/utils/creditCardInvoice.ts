/**
 * Which backend invoice belongs to a dashboard month.
 *
 * The dashboard month is the month the invoice is DUE in (the same competence
 * cardCompetenceDate assigns to card purchases), while the backend invoice
 * endpoint is keyed by the month the invoice CLOSES in — the convention the
 * credit-cards screen already uses when it derives a due date from its
 * selected invoice month: due in the closing month when dueDay > closingDay,
 * otherwise due in the following month. Inverting that here keeps the widget
 * on the invoice that actually falls due in the selected month instead of
 * always showing today's next due date.
 */
export interface CreditCardCycle {
  dueDay?: number | null;
  closingDay?: number | null;
}

/** Months between the closing month and the due month (0 or 1). */
export function dueMonthOffset(card: CreditCardCycle): number {
  return card.closingDay && card.dueDay && card.dueDay > card.closingDay ? 0 : 1;
}

/** Backend invoice month ("yyyy-MM") whose due date falls in `selectedMonth`. */
export function invoiceMonthKeyForDueMonth(selectedMonth: Date, card: CreditCardCycle): string {
  const invoiceMonth = new Date(
    selectedMonth.getFullYear(),
    selectedMonth.getMonth() - dueMonthOffset(card),
    1
  );
  const month = String(invoiceMonth.getMonth() + 1).padStart(2, '0');
  return `${invoiceMonth.getFullYear()}-${month}`;
}

/** Due date inside the selected month, clamped to its last day; null without a dueDay. */
export function dueDateInSelectedMonth(selectedMonth: Date, card: CreditCardCycle): Date | null {
  if (!card.dueDay) return null;
  const lastDay = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0).getDate();
  return new Date(
    selectedMonth.getFullYear(),
    selectedMonth.getMonth(),
    Math.min(card.dueDay, lastDay)
  );
}

export interface InvoiceAmounts {
  total?: number | null;
  projectedTotal?: number | null;
  totalWithProjected?: number | null;
  projectedTransactions?: ReadonlyArray<{ amount?: number | string | null }> | null;
}

export interface InvoiceDebt {
  /** Invoice total already launched. */
  invoiceTotal: number;
  /** Projected recurring amount not launched yet (0 when unavailable). */
  projectedTotal: number;
  /** What will be due: invoice + projected. Never negative. */
  totalWithProjected: number;
  hasProjected: boolean;
}

/**
 * Debt of one invoice including projected recurring charges. Prefers the
 * backend's totalWithProjected, then total + projectedTotal, then the sum of
 * the projected transactions themselves, so older backends without the
 * projected fields still show the plain invoice total.
 */
export function invoiceDebt(invoice: InvoiceAmounts | null | undefined): InvoiceDebt {
  const invoiceTotal = Number(invoice?.total ?? 0) || 0;
  const projectedFromList = (invoice?.projectedTransactions ?? []).reduce(
    (sum, item) => sum + (Number(item?.amount) || 0),
    0
  );
  const projectedTotal =
    invoice?.projectedTotal !== undefined && invoice?.projectedTotal !== null
      ? Number(invoice.projectedTotal) || 0
      : projectedFromList;
  const totalWithProjected =
    invoice?.totalWithProjected !== undefined && invoice?.totalWithProjected !== null
      ? Number(invoice.totalWithProjected) || 0
      : invoiceTotal + projectedTotal;
  return {
    invoiceTotal,
    projectedTotal,
    totalWithProjected: Math.max(0, totalWithProjected),
    hasProjected: projectedTotal !== 0 || (invoice?.projectedTransactions?.length ?? 0) > 0,
  };
}
