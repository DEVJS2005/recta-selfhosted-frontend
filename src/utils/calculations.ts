import { startOfMonth, endOfMonth, isWithinInterval, subMonths, isBefore, isAfter, isSameDay, addDays, addWeeks, addMonths, addYears } from 'date-fns';
import { Transaction, CategoryData, MonthlyComparison, RecurringTransaction, Account } from '../types';
import { TransactionType, AccountType } from '../lib/enums';
import { isZeroBalanceTransaction } from './zeroBalance';

/**
 * Invoice payment (`invoice_pay:` marker): money moving from a bank account to a card. Reports
 * count card purchases in invoice due month and category, so the payment never counts as income or
 * expense there, or the purchases would count twice (fdbk #170).
 */
export const isInvoicePayment = (transaction: Pick<Transaction, 'attachmentUrl'>): boolean =>
  transaction.attachmentUrl?.startsWith('invoice_pay:') ?? false;

export const cardCompetenceDate = (date: Date, account?: Account): Date => {
  if (!account || account.type !== AccountType.CREDIT || !account.dueDay) return date;
  const closing = account.closingDay;
  let invoice = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  if (closing) {
    const periodStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, closing));
    const periodEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), closing));
    if (date >= periodEnd) invoice = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
    else if (date < periodStart) invoice = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  }
  const dueMonth = closing && account.dueDay <= closing ? invoice.getUTCMonth() + 1 : invoice.getUTCMonth();
  const last = new Date(Date.UTC(invoice.getUTCFullYear(), dueMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(invoice.getUTCFullYear(), dueMonth, Math.min(account.dueDay, last)));
};
export const getTotalIncome = (transactions: Transaction[] | undefined): number => {
  if (!transactions || !Array.isArray(transactions)) {
    return 0;
  }
  return transactions
    .filter(t => t.type === TransactionType.INCOME && !isZeroBalanceTransaction(t))
    .reduce((sum, t) => sum + (t.amount || 0), 0);
};

export const getTotalExpense = (transactions: Transaction[] | undefined): number => {
  if (!transactions || !Array.isArray(transactions)) {
    return 0;
  }
  return transactions
    .filter(t => t.type === TransactionType.EXPENSE && !isZeroBalanceTransaction(t))
    .reduce((sum, t) => sum + (t.amount || 0), 0);
};

export const getBalance = (transactions: Transaction[] | undefined): number => {
  return getTotalIncome(transactions) - getTotalExpense(transactions);
};

export const getTransactionsByMonth = (transactions: Transaction[] | undefined, date: Date = new Date(), accounts?: Account[]): Transaction[] => {
  if (!transactions || !Array.isArray(transactions)) {
    return [];
  }
  
  const start = startOfMonth(date);
  const end = endOfMonth(date);
  
  return transactions.filter(t => {
    if (!t || !t.date) return false;
    // Convert string date to Date if needed
    const transactionDate = typeof t.date === 'string' ? new Date(t.date) : t.date;
    return isWithinInterval(cardCompetenceDate(transactionDate, accounts?.find(a => a.id === t.accountId)), { start, end });
  });
};

export const getTransactionsByCategory = (transactions: Transaction[] | undefined): CategoryData[] => {
  if (!transactions || !Array.isArray(transactions)) {
    return [];
  }
  
  const categoryMap: Record<string, { receita: number; despesa: number }> = {};
  
  transactions.forEach(t => {
    // Ignorar transferências e alocações
    if (t.type === TransactionType.TRANSFER || t.type === TransactionType.ALLOCATION || isZeroBalanceTransaction(t)) {
      return;
    }
    
    const category = t.category || 'Sem categoria';
    if (!categoryMap[category]) {
      categoryMap[category] = { receita: 0, despesa: 0 };
    }
    
    // Mapear TransactionType para propriedades do objeto de dados (usado pelos gráficos)
    if (t.type === TransactionType.INCOME) {
      categoryMap[category].receita += t.amount || 0;
    } else if (t.type === TransactionType.EXPENSE) {
      categoryMap[category].despesa += t.amount || 0;
    }
  });

  return Object.entries(categoryMap).map(([name, amounts]) => ({
    name,
    receita: amounts.receita,
    despesa: amounts.despesa,
    total: amounts.receita - amounts.despesa,
  }));
};

// Calcular transações recorrentes para um mês específico
export const getRecurringTransactionsForMonth = (
  recurringTransactions: RecurringTransaction[],
  targetMonth: Date
): Transaction[] => {
  const monthStart = startOfMonth(targetMonth);
  const monthEnd = endOfMonth(targetMonth);
  monthEnd.setHours(23, 59, 59, 999);
  const projected: Transaction[] = [];
  
  recurringTransactions.forEach(recurring => {
    if (!recurring.isActive) return;
    
    // Verificar se a transação recorrente está ativa neste mês
    if (recurring.endDate) {
      const endDate = new Date(recurring.endDate);
      endDate.setHours(0, 0, 0, 0);
      // Se endDate está antes do início do mês, não incluir
      if (isBefore(endDate, monthStart)) return;
    }
    
    if (recurring.startDate) {
      const startDate = new Date(recurring.startDate);
      startDate.setHours(0, 0, 0, 0);
      // Se startDate está depois do fim do mês, não incluir
      if (isAfter(startDate, monthEnd)) return;
    }
    
    // Começar a partir do startDate (se disponível e dentro do período) ou nextDueDate
    let baseDate: Date;
    if (recurring.startDate) {
      const startDate = new Date(recurring.startDate);
      startDate.setHours(0, 0, 0, 0);
      const nextDue = new Date(recurring.nextDueDate);
      nextDue.setHours(0, 0, 0, 0);
      // Usar a data mais antiga entre startDate e nextDueDate
      baseDate = isBefore(startDate, nextDue) ? startDate : nextDue;
    } else {
      baseDate = new Date(recurring.nextDueDate);
      baseDate.setHours(0, 0, 0, 0);
    }
    
    let currentDate = new Date(baseDate);
    
    // Avançar até chegar no mês alvo
    while (isBefore(currentDate, monthStart)) {
      switch (recurring.frequency) {
        case 'daily':
          currentDate = addDays(currentDate, 1);
          break;
        case 'weekly':
          currentDate = addWeeks(currentDate, 1);
          break;
        case 'biweekly':
          currentDate = addWeeks(currentDate, 2);
          break;
        case 'monthly':
          currentDate = addMonths(currentDate, 1);
          break;
        case 'yearly':
          currentDate = addYears(currentDate, 1);
          break;
      }
      
      // Proteção contra loop infinito
      if (isAfter(currentDate, addMonths(monthEnd, 2))) break;
    }
    
    // Adicionar todas as ocorrências dentro do mês
    let iterations = 0;
    const maxIterations = 31; // Máximo de ocorrências por mês (diária)
    
    while ((isBefore(currentDate, monthEnd) || isSameDay(currentDate, monthEnd)) && iterations < maxIterations) {
      // Verificar se está dentro do período válido da recorrente
      if (recurring.startDate) {
        const startDate = new Date(recurring.startDate);
        startDate.setHours(0, 0, 0, 0);
        if (isBefore(currentDate, startDate)) {
          // Pular para startDate
          currentDate = new Date(startDate);
          currentDate.setHours(0, 0, 0, 0);
          // Se startDate está depois do mês, parar
          if (isAfter(currentDate, monthEnd)) break;
          continue;
        }
      }
      
      if (recurring.endDate) {
        const endDate = new Date(recurring.endDate);
        endDate.setHours(0, 0, 0, 0);
        if (isAfter(currentDate, endDate)) break;
      }
      
      // Verificar se a data está dentro do mês alvo
      if ((isAfter(currentDate, monthStart) || isSameDay(currentDate, monthStart)) && 
          (isBefore(currentDate, monthEnd) || isSameDay(currentDate, monthEnd))) {
        projected.push({
          id: `projected-${recurring.id}-${currentDate.getTime()}`,
          description: recurring.description,
          amount: recurring.amount,
          type: recurring.type,
          category: recurring.category,
          categoryName: recurring.categoryName,
          date: new Date(currentDate),
          paid: false,
          accountId: recurring.accountId,
          userId: recurring.userId,
          recurringTransactionId: recurring.id,
        } as Transaction);
      }
      
      switch (recurring.frequency) {
        case 'daily':
          currentDate = addDays(currentDate, 1);
          break;
        case 'weekly':
          currentDate = addWeeks(currentDate, 1);
          break;
        case 'biweekly':
          currentDate = addWeeks(currentDate, 2);
          break;
        case 'monthly':
          currentDate = addMonths(currentDate, 1);
          break;
        case 'yearly':
          currentDate = addYears(currentDate, 1);
          break;
      }
      
      iterations++;
      
      // Se já passou do mês, parar
      if (isAfter(currentDate, monthEnd)) break;
    }
  });
  
  return projected;
};

/**
 * Recurring id of a projected occurrence. Projected rows now carry
 * `recurringTransactionId` directly; the id fallback is only for rows built
 * before that field existed. Their id is `projected-<recurringId>-<timestamp>`
 * and recurring ids are UUIDs, so the timestamp must be anchored at the end:
 * a lazy `(.+?)-` captured just the first UUID segment and never matched a
 * real recurringTransactionId, so nothing was ever deduplicated.
 */
export const projectedRecurringId = (
  projected: Pick<Transaction, 'id' | 'recurringTransactionId'>
): string | undefined => {
  if (projected.recurringTransactionId) return projected.recurringTransactionId;
  return projected.id?.match(/^projected-(.+)-\d+$/)?.[1];
};

const dayKey = (date: Date): string =>
  `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/**
 * Projected recurring occurrences that are not already represented by a real
 * transaction. Matching is per occurrence, not per recurring rule: a weekly
 * rule launched once in the month keeps its other projected occurrences.
 * Each real transaction in the same month consumes one projected occurrence
 * of the same rule — the same-day one when there is one (launched on the due
 * date), otherwise the nearest one (launched early/late for that occurrence).
 */
export const dedupeProjectedRecurring = (
  projected: Transaction[],
  existing: Transaction[]
): Transaction[] => {
  const remaining = [...projected];
  const launched = existing
    .filter(t => t.recurringTransactionId)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  for (const real of launched) {
    const realDate = new Date(real.date);
    let bestIndex = -1;
    let bestDistance = Infinity;
    remaining.forEach((candidate, index) => {
      if (projectedRecurringId(candidate) !== real.recurringTransactionId) return;
      const candidateDate = new Date(candidate.date);
      if (
        candidateDate.getFullYear() !== realDate.getFullYear() ||
        candidateDate.getMonth() !== realDate.getMonth()
      ) {
        return;
      }
      const distance =
        dayKey(candidateDate) === dayKey(realDate)
          ? 0
          : Math.abs(candidateDate.getTime() - realDate.getTime());
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) remaining.splice(bestIndex, 1);
  }

  return remaining;
};

export const getMonthlyComparison = (
  transactions: Transaction[], 
  months: number = 6, 
  baseMonth?: Date,
  recurringTransactions?: RecurringTransaction[],
  // Não filtra mais por tipo de conta (fdbk #170); mantido para os chamadores
  accounts?: Account[]
): MonthlyComparison[] => {
  const comparisons: MonthlyComparison[] = [];
  const base = baseMonth ? startOfMonth(baseMonth) : startOfMonth(new Date());
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Só entradas e saídas: sem movimentações internas nem pagamento de fatura
  const reportableTransactions = (transactions: Transaction[]): Transaction[] => {
    return transactions.filter(transaction => {
      // Excluir transferências e alocações (movimentações internas)
      if (transaction.type === TransactionType.TRANSFER || transaction.type === TransactionType.ALLOCATION) {
        return false;
      }
      
      // Compras no cartão contam no vencimento da fatura; o pagamento da fatura não (fdbk #170)
      return !isInvoicePayment(transaction);
    });
  };

  for (let i = months - 1; i >= 0; i--) {
    const monthDate = subMonths(base, i);
    const monthEnd = endOfMonth(monthDate);
    const isPastMonth = isBefore(monthEnd, today);
    
    const monthTransactions = getTransactionsByMonth(transactions, monthDate, accounts);
    
    // Para meses passados: usar apenas transações liquidadas (já pagas/recebidas)
    // Para meses futuros: incluir todas as transações + recorrências projetadas
    let allMonthTransactions: Transaction[];
    
    if (isPastMonth) {
      // Mês passado: apenas liquidadas
      allMonthTransactions = getLiquidatedTransactions(monthTransactions);
    } else {
      // Mês atual ou futuro: incluir todas + recorrências projetadas
      // Mas evitar duplicar transações que já foram processadas
      allMonthTransactions = [...monthTransactions];
      if (recurringTransactions && recurringTransactions.length > 0) {
        const projectedRecurring = getRecurringTransactionsForMonth(recurringTransactions, monthDate);
        const newProjectedRecurring = dedupeProjectedRecurring(projectedRecurring, monthTransactions);
        allMonthTransactions = [...monthTransactions, ...newProjectedRecurring];
      }
    }
    
    // Filtrar transações de cartão de crédito
    allMonthTransactions = reportableTransactions(allMonthTransactions);
    
    comparisons.push({
      month: monthDate.toLocaleString('pt-BR', { month: 'short', year: 'numeric' }),
      receita: getTotalIncome(allMonthTransactions),
      despesa: getTotalExpense(allMonthTransactions),
      saldo: getBalance(allMonthTransactions),
    });
  }

  return comparisons;
};

// Calcular evolução do saldo acumulado ao longo dos meses
export interface BalanceEvolution {
  month: string;
  saldo: number;
  saldoAcumulado: number;
}

export const getBalanceEvolution = (
  transactions: Transaction[],
  months: number = 12,
  baseMonth?: Date,
  recurringTransactions?: RecurringTransaction[],
  initialBalance: number = 0,
  accounts?: Account[]
): BalanceEvolution[] => {
  const evolution: BalanceEvolution[] = [];
  // Começar do mês atual (ou baseMonth se fornecido)
  const currentMonth = baseMonth ? startOfMonth(baseMonth) : startOfMonth(new Date());
  let accumulatedBalance = initialBalance;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Só entradas e saídas: sem movimentações internas nem pagamento de fatura
  const reportableTransactions = (transactions: Transaction[]): Transaction[] => {
    return transactions.filter(transaction => {
      // Excluir transferências e alocações (movimentações internas)
      if (transaction.type === TransactionType.TRANSFER || transaction.type === TransactionType.ALLOCATION) {
        return false;
      }
      
      // Compras no cartão contam no vencimento da fatura; o pagamento da fatura não (fdbk #170)
      return !isInvoicePayment(transaction);
    });
  };

  // Calcular os próximos 12 meses a partir do mês atual
  for (let i = 0; i < months; i++) {
    const monthDate = addMonths(currentMonth, i);
    const monthEnd = endOfMonth(monthDate);
    const isPastMonth = isBefore(monthEnd, today);
    const isCurrentMonth = monthDate.getMonth() === today.getMonth() && 
                           monthDate.getFullYear() === today.getFullYear();
    
    const monthTransactions = getTransactionsByMonth(transactions, monthDate, accounts);
    
    // Para meses passados: usar apenas transações liquidadas (já pagas/recebidas)
    // Para meses futuros: incluir todas as transações + recorrências projetadas
    let allMonthTransactions: Transaction[];
    
    if (isPastMonth) {
      // Mês passado: apenas liquidadas
      allMonthTransactions = getLiquidatedTransactions(monthTransactions);
    } else {
      // Mês atual ou futuro: incluir todas + recorrências projetadas
      // Mas evitar duplicar transações que já foram processadas
      allMonthTransactions = [...monthTransactions];
      if (recurringTransactions && recurringTransactions.length > 0) {
        const projectedRecurring = getRecurringTransactionsForMonth(recurringTransactions, monthDate);
        const newProjectedRecurring = dedupeProjectedRecurring(projectedRecurring, monthTransactions);
        allMonthTransactions = [...monthTransactions, ...newProjectedRecurring];
      }
    }
    
    // Filtrar transações de cartão de crédito
    allMonthTransactions = reportableTransactions(allMonthTransactions);
    
    // Calcular receitas e despesas do mês
    const monthIncome = getTotalIncome(allMonthTransactions);
    const monthExpense = getTotalExpense(allMonthTransactions);
    const monthBalance = monthIncome - monthExpense;
    
    // Para o mês atual: o initialBalance já inclui todas as transações pagas do mês atual
    // Então não devemos adicionar/subtrair as transações liquidadas novamente
    // Apenas adicionar transações pendentes e recorrências projetadas
    if (isCurrentMonth && i === 0) {
      // Separar transações liquidadas (já refletidas no saldo) das pendentes
      // const liquidatedCurrentMonth = getLiquidatedTransactions(monthTransactions); // Not currently used
      // Card purchases pending on an invoice are not cash leaving this month:
      // they settle when the invoice is paid, so counting them here as well
      // would double-count against the invoice payment.
      const creditAccountIds = new Set((accounts ?? []).filter(a => a.type === AccountType.CREDIT).map(a => a.id));
      const pendingCurrentMonth = monthTransactions.filter(t => t.paid === false && !creditAccountIds.has(t.accountId));
      
      // Apenas processar transações pendentes (não liquidadas)
      const pendingFiltered = reportableTransactions(pendingCurrentMonth);
      const pendingIncome = getTotalIncome(pendingFiltered);
      const pendingExpense = getTotalExpense(pendingFiltered);
      
      // Adicionar recorrências projetadas que ainda não foram processadas
      let projectedIncome = 0;
      let projectedExpense = 0;
      if (recurringTransactions && recurringTransactions.length > 0) {
        const projectedRecurring = getRecurringTransactionsForMonth(recurringTransactions, monthDate);
        const newProjectedRecurring = dedupeProjectedRecurring(projectedRecurring, monthTransactions);
        const projectedFiltered = reportableTransactions(newProjectedRecurring);
        projectedIncome = getTotalIncome(projectedFiltered);
        projectedExpense = getTotalExpense(projectedFiltered);
      }
      
      // Saldo acumulado do mês atual = saldo atual (já tem transações liquidadas) 
      // + apenas transações pendentes + recorrências projetadas
      accumulatedBalance = accumulatedBalance + pendingIncome - pendingExpense + projectedIncome - projectedExpense;
    } else {
      // Para meses futuros: adicionar receitas e subtrair despesas normalmente
      accumulatedBalance = accumulatedBalance + monthIncome - monthExpense;
    }
    
    evolution.push({
      month: monthDate.toLocaleString('pt-BR', { month: 'short', year: 'numeric' }),
      saldo: monthBalance,
      saldoAcumulado: accumulatedBalance,
    });
  }

  return evolution;
};

export interface DailyCashFlowDay {
  day: number;
  income: number;
  expense: number;
  balance: number;
}

export interface DailyCashFlow {
  initialBalance: number;
  days: DailyCashFlowDay[];
}

const transactionDay = (transaction: Transaction): Date => {
  const rawDate: unknown = transaction.date;
  if (typeof rawDate === 'string') {
    // API dates are calendar days; parse the YYYY-MM-DD part as local so a
    // UTC-midnight string does not land on the previous day in UTC-3.
    const [year, month, day] = rawDate.slice(0, 10).split('-').map(Number);
    if (year && month && day) return new Date(year, month - 1, day);
  }
  const date = new Date(transaction.date);
  date.setHours(0, 0, 0, 0);
  return date;
};

/**
 * Daily cash flow of one month, reconciled with `totalAvailableBalance`
 * (the sum of the non-credit, non-excluded account balances).
 *
 * Cash scope: money in/out of those accounts. A card purchase is not cash
 * leaving an account, so credit-account rows are excluded; paying the
 * invoice is, so the `invoice_pay:` expense is included even though reports
 * exclude it (there the purchases already counted). Internal transfers and
 * allocations move money between own accounts and stay out.
 *
 * Past months show settled rows only. The current and future months also
 * show `paid === false` rows and projected recurring occurrences,
 * deduplicated against the real rows of the month, so the line reaches the
 * expected month-end balance instead of stopping at what already settled.
 *
 * Initial balance: `totalAvailableBalance` already contains every settled
 * row, whenever dated, and none of the pending/projected ones. So the
 * balance at the start of the selected month is the current total minus the
 * settled cash flow dated from that month on, plus — for a future month —
 * the pending/projected cash flow of the intervening months (from the
 * current month on) that will settle before it starts. Subtracting the
 * whole selected month (pending included) would remove money that was
 * never in the balance.
 */
export const getDailyCashFlow = (input: {
  transactions: Transaction[];
  recurringTransactions?: RecurringTransaction[];
  accounts?: Account[];
  selectedMonth: Date;
  totalAvailableBalance: number;
  today?: Date;
}): DailyCashFlow => {
  const {
    transactions,
    recurringTransactions = [],
    accounts = [],
    selectedMonth,
    totalAvailableBalance,
  } = input;
  const today = input.today ? new Date(input.today) : new Date();
  today.setHours(0, 0, 0, 0);

  const monthStart = startOfMonth(selectedMonth);
  const monthEnd = endOfMonth(selectedMonth);
  const currentMonthStart = startOfMonth(today);
  const isPastMonth = isBefore(monthEnd, today);
  const isFutureMonth = isAfter(monthStart, currentMonthStart);

  const accountById = new Map(accounts.filter(a => a.id).map(a => [a.id!, a]));
  const isCashTransaction = (transaction: Transaction): boolean => {
    const account = transaction.accountId ? accountById.get(transaction.accountId) : undefined;
    // Invoice payment: cash leaves the source account for the card.
    if (isInvoicePayment(transaction)) {
      return transaction.type === TransactionType.EXPENSE && !account?.excludeFromTotal;
    }
    if (transaction.type !== TransactionType.INCOME && transaction.type !== TransactionType.EXPENSE) {
      return false;
    }
    if (!account) return true; // no account / unknown account: still the user's cash movement
    // Card purchases settle through the invoice payment, not on purchase day;
    // excluded accounts are outside totalAvailableBalance, so outside here too.
    return account.type !== AccountType.CREDIT && !account.excludeFromTotal;
  };
  const cashFlowOf = (rows: Transaction[]): number =>
    rows.reduce(
      (sum, t) => sum + (t.type === TransactionType.INCOME ? t.amount || 0 : -(t.amount || 0)),
      0
    );
  const inMonth = (transaction: Transaction, start: Date): boolean => {
    const date = transactionDay(transaction);
    return !isBefore(date, start) && !isAfter(date, endOfMonth(start));
  };
  const projectedCashForMonth = (start: Date): Transaction[] => {
    if (recurringTransactions.length === 0) return [];
    const monthRows = transactions.filter(t => inMonth(t, start));
    return dedupeProjectedRecurring(
      getRecurringTransactionsForMonth(recurringTransactions, start),
      monthRows
    ).filter(isCashTransaction);
  };

  const cashTransactions = transactions.filter(isCashTransaction);

  // Settled cash flow from the selected month on is already inside
  // totalAvailableBalance; remove it to stand at the month's start.
  let initialBalance =
    totalAvailableBalance -
    cashFlowOf(
      cashTransactions.filter(
        t => t.paid !== false && !isBefore(transactionDay(t), monthStart)
      )
    );

  if (isFutureMonth) {
    // Pending/projected flow of the intervening months settles before the
    // selected month starts, so its start balance must already reflect it.
    for (
      let start = currentMonthStart;
      isBefore(start, monthStart);
      start = addMonths(start, 1)
    ) {
      initialBalance += cashFlowOf(
        cashTransactions.filter(t => t.paid === false && inMonth(t, start))
      );
      initialBalance += cashFlowOf(projectedCashForMonth(start));
    }
  }

  const monthRows = cashTransactions.filter(t => inMonth(t, monthStart));
  const visibleRows = isPastMonth
    ? monthRows.filter(t => t.paid !== false)
    : [...monthRows, ...projectedCashForMonth(monthStart)];

  let runningBalance = initialBalance;
  const days: DailyCashFlowDay[] = [];
  for (let day = 1; day <= monthEnd.getDate(); day++) {
    const dayRows = visibleRows.filter(t => transactionDay(t).getDate() === day);
    const income = getTotalIncome(dayRows);
    const expense = getTotalExpense(dayRows);
    runningBalance += income - expense;
    days.push({ day, income, expense, balance: runningBalance });
  }

  return { initialBalance, days };
};

// Separar transações liquidadas (pagos/recebidos) de pendentes
export const getLiquidatedTransactions = (transactions: Transaction[] | undefined): Transaction[] => {
  if (!transactions || !Array.isArray(transactions)) {
    return [];
  }
  // Retorna apenas transações marcadas como pagas/recebidas
  // Para retrocompatibilidade: se paid não existe, assume como pago (comportamento antigo)
  return transactions.filter(t => t && t.paid !== false); // undefined ou true = pago
};

// Transações pendentes (não pagas/recebidas)
export const getPendingTransactions = (transactions: Transaction[] | undefined): Transaction[] => {
  if (!transactions || !Array.isArray(transactions)) {
    return [];
  }
  return transactions.filter(t => t.paid === false);
};

// Transações futuras (por data, independente de pagamento)
/**
 * Future transactions inside the next `days` days (default 30, the projected-balance
 * widget window). Without the upper bound the widget summed every future entry ever
 * registered, including salaries a year ahead (fdbk saldo previsto).
 */
export const getFutureTransactions = (
  transactions: Transaction[] | undefined,
  days = 30,
  today = new Date()
): Transaction[] => {
  if (!transactions || !Array.isArray(transactions)) {
    return [];
  }
  const start = new Date(today);
  start.setHours(0, 0, 0, 0);
  const end = addDays(start, days);

  return transactions.filter(t => {
    const transactionDate = new Date(t.date);
    transactionDate.setHours(0, 0, 0, 0);
    return isAfter(transactionDate, start) && !isAfter(transactionDate, end);
  });
};

/**
 * Best day to buy on a card: the day after the invoice closes, so the purchase lands
 * on the next invoice with the longest time to pay. The old rule subtracted an offset
 * from the closing day, pointing before the close (fdbk melhor dia).
 */
export const bestDayToBuy = (closingDay: number): number =>
  closingDay >= 31 ? 1 : closingDay + 1;

/**
 * REGRA DE NEGÓCIO CRÍTICA:
 * Esta função calcula APENAS projeções visuais no frontend.
 * Essas transações NÃO existem no banco de dados e NÃO afetam:
 * - Saldos de contas
 * - Limites de cartão de crédito
 * - Cálculos financeiros reais
 * 
 * Transações reais são criadas APENAS pelo cronjob no dia do vencimento.
 * 
 * Calcular transações previstas a partir de recorrentes (apenas projeção visual)
 */
export const getProjectedRecurringTransactions = (
  recurringTransactions: RecurringTransaction[],
  daysAhead: number = 30
): Transaction[] => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const endDate = new Date(today);
  endDate.setDate(endDate.getDate() + daysAhead);
  
  const projected: Transaction[] = [];
  
  recurringTransactions.forEach(recurring => {
    if (!recurring.isActive) return;
    if (recurring.endDate && isAfter(today, recurring.endDate)) return;
    
    let currentDate = new Date(recurring.nextDueDate);
    currentDate.setHours(0, 0, 0, 0);
    
    // Se a próxima data já passou, calcular a próxima ocorrência
    if (isBefore(currentDate, today)) {
      switch (recurring.frequency) {
        case 'daily':
          while (isBefore(currentDate, today)) {
            currentDate = addDays(currentDate, 1);
          }
          break;
        case 'weekly':
          while (isBefore(currentDate, today)) {
            currentDate = addWeeks(currentDate, 1);
          }
          break;
        case 'biweekly':
          while (isBefore(currentDate, today)) {
            currentDate = addWeeks(currentDate, 2);
          }
          break;
        case 'monthly':
          while (isBefore(currentDate, today)) {
            currentDate = addMonths(currentDate, 1);
          }
          break;
        case 'yearly':
          while (isBefore(currentDate, today)) {
            currentDate = addYears(currentDate, 1);
          }
          break;
      }
    }
    
    // Adicionar todas as ocorrências dentro do período (máximo 365 para evitar loops infinitos)
    let iterations = 0;
    const maxIterations = 365;
    
    while ((isBefore(currentDate, endDate) || isSameDay(currentDate, endDate)) && iterations < maxIterations) {
      if (!recurring.endDate || isBefore(currentDate, recurring.endDate) || isSameDay(currentDate, recurring.endDate)) {
        projected.push({
          id: `projected-${recurring.id}-${currentDate.getTime()}`,
          description: recurring.description,
          amount: recurring.amount,
          type: recurring.type,
          category: recurring.category,
          categoryName: recurring.categoryName,
          date: new Date(currentDate),
          paid: false,
          accountId: recurring.accountId,
          userId: recurring.userId,
          recurringTransactionId: recurring.id,
        } as Transaction);
      }
      
      switch (recurring.frequency) {
        case 'daily':
          currentDate = addDays(currentDate, 1);
          break;
        case 'weekly':
          currentDate = addWeeks(currentDate, 1);
          break;
        case 'biweekly':
          currentDate = addWeeks(currentDate, 2);
          break;
        case 'monthly':
          currentDate = addMonths(currentDate, 1);
          break;
        case 'yearly':
          currentDate = addYears(currentDate, 1);
          break;
      }
      
      iterations++;
    }
  });
  
  return projected;
};

