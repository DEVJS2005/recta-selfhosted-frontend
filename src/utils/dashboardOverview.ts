/**
 * Dashboard overview chart payloads returned by the backend.
 *
 * `dailyCashFlow` and the corrected `fixedVsVariable` share the headline
 * basis: actual transactions in every paid state plus projected recurring
 * occurrences deduplicated against those actuals, with card purchases placed
 * on the invoice due date. The daily balance accumulates from zero on the
 * first day of the selected month.
 *
 * The resolvers prefer that backend series, but only when it is complete and
 * belongs to the selected month. An older backend, a cached response for a
 * different month, or a malformed payload keeps the local calculation as a
 * fallback instead of rendering stale or partial numbers.
 */

export interface DashboardDailyCashFlowDay {
  day: number;
  date: string;
  income: number;
  expense: number;
  balance: number;
}

export interface DashboardDailyCashFlow {
  month: string;
  totalIncome: number;
  totalExpense: number;
  balance: number;
  maxBalance: number;
  minBalance: number;
  data: DashboardDailyCashFlowDay[];
}

export interface DashboardFixedVsVariable {
  fixed: number;
  variable: number;
  fixedPercentage: number;
  variablePercentage: number;
}

export interface DailyCashFlowChartDay {
  day: number;
  income: number;
  expense: number;
  balance: number;
}

export interface DailyCashFlowChartData {
  source: 'backend' | 'local';
  days: DailyCashFlowChartDay[];
  maxBalance: number;
  minBalance: number;
}

export interface FixedVsVariableChartData {
  source: 'backend' | 'local';
  fixed: number;
  variable: number;
  total: number;
  fixedPercentage: number;
  variablePercentage: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const daysInMonth = (month: string): number | undefined => {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return undefined;

  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return undefined;

  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
};

export const isDashboardDailyCashFlowForMonth = (
  value: DashboardDailyCashFlow | undefined,
  selectedMonth: string
): value is DashboardDailyCashFlow => {
  const expectedDays = daysInMonth(selectedMonth);
  if (!value || !expectedDays || value.month !== selectedMonth) return false;
  if (!Array.isArray(value.data) || value.data.length !== expectedDays) return false;
  if (
    !isFiniteNumber(value.totalIncome) ||
    !isFiniteNumber(value.totalExpense) ||
    !isFiniteNumber(value.balance) ||
    !isFiniteNumber(value.maxBalance) ||
    !isFiniteNumber(value.minBalance)
  ) {
    return false;
  }

  return value.data.every((day, index) => {
    const expectedDay = index + 1;
    return (
      day.day === expectedDay &&
      day.date === `${selectedMonth}-${String(expectedDay).padStart(2, '0')}` &&
      isFiniteNumber(day.income) &&
      day.income >= 0 &&
      isFiniteNumber(day.expense) &&
      day.expense >= 0 &&
      isFiniteNumber(day.balance)
    );
  });
};

export const resolveDailyCashFlow = (
  backend: DashboardDailyCashFlow | undefined,
  selectedMonth: string,
  fallback: Omit<DailyCashFlowChartData, 'source'>
): DailyCashFlowChartData => {
  if (!isDashboardDailyCashFlowForMonth(backend, selectedMonth)) {
    return { source: 'local', ...fallback };
  }

  return {
    source: 'backend',
    days: backend.data.map(({ day, income, expense, balance }) => ({
      day,
      income,
      expense,
      balance,
    })),
    maxBalance: backend.maxBalance,
    minBalance: backend.minBalance,
  };
};

export const resolveFixedVsVariable = (
  backend: DashboardFixedVsVariable | undefined,
  backendDailyCashFlow: DashboardDailyCashFlow | undefined,
  selectedMonth: string,
  fallback: Omit<FixedVsVariableChartData, 'source'>
): FixedVsVariableChartData => {
  // `fixedVsVariable` existed before the backend correction, but on a
  // different basis. A valid dailyCashFlow for the same month is the
  // capability marker for the corrected overview; without it, do not trust
  // the older fixed/variable split over the local fallback.
  if (
    !backend ||
    !isDashboardDailyCashFlowForMonth(backendDailyCashFlow, selectedMonth) ||
    !isFiniteNumber(backend.fixed) ||
    backend.fixed < 0 ||
    !isFiniteNumber(backend.variable) ||
    backend.variable < 0 ||
    !isFiniteNumber(backend.fixedPercentage) ||
    !isFiniteNumber(backend.variablePercentage)
  ) {
    return { source: 'local', ...fallback };
  }

  const total = backend.fixed + backend.variable;
  return {
    source: 'backend',
    fixed: backend.fixed,
    variable: backend.variable,
    total,
    // Derive the percentages from the amounts actually charted so the cards,
    // pie slices and legend cannot disagree because of a stale percentage.
    fixedPercentage: total > 0 ? (backend.fixed / total) * 100 : 0,
    variablePercentage: total > 0 ? (backend.variable / total) * 100 : 0,
  };
};
