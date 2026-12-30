// Dashboard chart checks (node scripts/test-dashboard-charts.mjs):
// - projected recurring deduplication with UUID recurring ids
// - daily cash flow: pending + projected rows in current/future months,
//   settled-only past months, card purchases out, invoice payment in,
//   initial balance reconciled with the available balance
// - FixedVsVariable legend/tooltip use the translated slice name, and every
//   locale defines those labels
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const transpile = (relativePath) =>
  ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

// Temp dir inside the repo so the transpiled module resolves date-fns.
const dir = mkdtempSync(join(process.cwd(), 'scripts', '.tmp-dashboard-charts-'));
try {
  writeFileSync(join(dir, 'enums.mjs'), transpile('../src/lib/enums.ts'));
  const calculations = transpile('../src/utils/calculations.ts')
    .replace(/from\s+['"]\.\.\/types['"];?/g, '')
    .replace(/from\s+['"]\.\.\/lib\/enums['"]/g, "from './enums.mjs'");
  writeFileSync(join(dir, 'calculations.mjs'), calculations);
  const {
    dedupeProjectedRecurring,
    projectedRecurringId,
    getRecurringTransactionsForMonth,
    getDailyCashFlow,
  } = await import(join(dir, 'calculations.mjs'));

  const RENT_ID = '11111111-2222-3333-4444-555555555555';
  const GYM_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  // Legacy projected id: the whole UUID is the recurring id, not the first
  // segment a lazy regex used to capture.
  assert.equal(
    projectedRecurringId({ id: `projected-${RENT_ID}-1798761600000` }),
    RENT_ID
  );
  assert.equal(
    projectedRecurringId({ id: 'anything', recurringTransactionId: GYM_ID }),
    GYM_ID
  );

  // Dedupe is per occurrence: one launched weekly occurrence keeps the rest.
  const weekly = [6, 13, 20, 27].map((day) => ({
    id: `projected-${GYM_ID}-${new Date(2027, 0, day).getTime()}`,
    recurringTransactionId: GYM_ID,
    type: 'EXPENSE',
    amount: 25,
    date: new Date(2027, 0, day),
  }));
  const launchedWeekly = [
    { type: 'EXPENSE', amount: 25, date: new Date(2027, 0, 13), recurringTransactionId: GYM_ID },
  ];
  assert.deepEqual(
    dedupeProjectedRecurring(weekly, launchedWeekly).map((t) => t.date.getDate()),
    [6, 20, 27]
  );
  // Launched early for the Jan 20 occurrence: that occurrence is consumed,
  // not the earlier missed one.
  const launchedEarly = [
    { type: 'EXPENSE', amount: 25, date: new Date(2027, 0, 18), recurringTransactionId: GYM_ID },
  ];
  assert.deepEqual(
    dedupeProjectedRecurring(weekly, launchedEarly).map((t) => t.date.getDate()),
    [6, 13, 27]
  );

  const accounts = [
    { id: 'bank', type: 'CHECKING', balance: 0 },
    { id: 'card', type: 'CREDIT', balance: 0 },
    { id: 'reserve', type: 'SAVINGS', balance: 0, excludeFromTotal: true },
  ];
  const recurringTransactions = [
    {
      id: RENT_ID, description: 'Rent', amount: 1000, type: 'EXPENSE', category: 'HOUSING',
      frequency: 'monthly', startDate: new Date(2026, 11, 6), nextDueDate: new Date(2027, 0, 6),
      accountId: 'bank', isActive: true,
    },
    {
      id: GYM_ID, description: 'Gym', amount: 100, type: 'EXPENSE', category: 'HEALTHCARE',
      frequency: 'monthly', startDate: new Date(2027, 0, 18), nextDueDate: new Date(2027, 0, 18),
      accountId: 'bank', isActive: true,
    },
    {
      id: 'streaming-id', description: 'Streaming', amount: 50, type: 'EXPENSE', category: 'SUBSCRIPTIONS',
      frequency: 'monthly', startDate: new Date(2027, 0, 22), nextDueDate: new Date(2027, 0, 22),
      accountId: 'card', isActive: true,
    },
  ];

  // Projected rows carry the recurring id and are unpaid.
  const januaryProjected = getRecurringTransactionsForMonth(
    recurringTransactions,
    new Date(2027, 0, 1)
  );
  assert.equal(januaryProjected.length, 3);
  assert.ok(januaryProjected.every((t) => t.recurringTransactionId && t.paid === false));

  const transactions = [
    { type: 'INCOME', amount: 1000, date: new Date(2026, 11, 20), paid: true, accountId: 'bank' },
    { type: 'EXPENSE', amount: 150, date: new Date(2026, 11, 21), paid: false, accountId: 'bank' },
    { type: 'INCOME', amount: 3000, date: new Date(2027, 0, 5), paid: true, accountId: 'bank' },
    {
      type: 'EXPENSE', amount: 1000, date: new Date(2027, 0, 6), paid: true,
      accountId: 'bank', recurringTransactionId: RENT_ID,
    },
    { type: 'EXPENSE', amount: 777, date: new Date(2027, 0, 8), paid: true, accountId: 'reserve' },
    { type: 'EXPENSE', amount: 400, date: new Date(2027, 0, 10), paid: false, accountId: 'card' },
    {
      type: 'EXPENSE', amount: 250, date: new Date(2027, 0, 12), paid: true,
      accountId: 'bank', attachmentUrl: 'invoice_pay:card:2026-11',
    },
    { type: 'EXPENSE', amount: 200, date: new Date(2027, 0, 20), paid: false, accountId: 'bank' },
    { type: 'INCOME', amount: 500, date: new Date(2027, 0, 25), paid: false, accountId: 'bank' },
    { type: 'EXPENSE', amount: 999, date: new Date(2027, 1, 3), paid: true, accountId: 'bank' },
    { type: 'EXPENSE', amount: 300, date: new Date(2027, 1, 10), paid: false, accountId: 'bank' },
  ];
  // Settled cash in scope: 1000 + 3000 - 1000 - 250 - 999. The card purchase
  // is unpaid and not cash; the reserve account is outside the total.
  const totalAvailableBalance = 1751;
  const today = new Date(2027, 0, 15);
  const flow = (selectedMonth) =>
    getDailyCashFlow({
      transactions, recurringTransactions, accounts,
      selectedMonth, totalAvailableBalance, today,
    });
  const balanceOn = (result, day) => result.days[day - 1].balance;

  // Current month: initial balance is December's settled income; pending and
  // projected rows land on their days, rent is not duplicated, the card
  // purchase and card recurring stay out, the invoice payment is in.
  const january = flow(new Date(2027, 0, 1));
  assert.equal(january.initialBalance, 1000);
  assert.equal(balanceOn(january, 5), 4000);
  assert.equal(balanceOn(january, 6), 3000);
  assert.equal(balanceOn(january, 10), 3000);
  assert.equal(balanceOn(january, 12), 2750);
  assert.equal(balanceOn(january, 18), 2650);
  assert.equal(balanceOn(january, 20), 2450);
  assert.equal(balanceOn(january, 22), 2450);
  assert.equal(balanceOn(january, 31), 2950);
  assert.equal(january.days.reduce((sum, d) => sum + d.expense, 0), 1550);
  assert.equal(january.days.reduce((sum, d) => sum + d.income, 0), 3500);

  // Future month: starts where January is expected to end (intervening
  // pending/projected included), then its own pending/projected rows apply.
  const february = flow(new Date(2027, 1, 1));
  assert.equal(february.initialBalance, 2950);
  assert.equal(balanceOn(february, 3), 1951);
  assert.equal(balanceOn(february, 6), 951);
  assert.equal(balanceOn(february, 10), 651);
  assert.equal(balanceOn(february, 28), 551);

  // Past month: settled rows only — no pending, no projected recurring.
  const december = flow(new Date(2026, 11, 1));
  assert.equal(december.initialBalance, 0);
  assert.equal(balanceOn(december, 31), 1000);
  assert.equal(december.days.reduce((sum, d) => sum + d.expense, 0), 0);

  // FixedVsVariable: legend/tooltip labels are the translated slice names,
  // never the internal dataKey, and every locale defines them.
  const widget = readFileSync(
    new URL('../src/components/widgets/FixedVsVariableWidget.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(widget.includes('nameKey="name"'));
  assert.ok(widget.includes('value: entry.name'));
  assert.ok(/formatter=\{\(value: number, name: string\)/.test(widget));
  for (const locale of ['pt-BR', 'en-US', 'es-ES', 'fr-FR', 'ar-SA', 'ja-JP', 'ru-RU', 'zh-CN']) {
    const translations = JSON.parse(
      readFileSync(new URL(`../src/i18n/${locale}.json`, import.meta.url), 'utf8')
    );
    for (const key of ['fixedExpenses', 'variableExpenses', 'fixedVsVariable']) {
      assert.ok(translations[key], `${locale} missing ${key}`);
    }
  }

  console.log('dashboard chart checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
