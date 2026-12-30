// Credit-card invoice month/debt tests (node scripts/test-credit-card-invoice.mjs).
// The dashboard month is the DUE month; the backend invoice is keyed by the
// CLOSING month. A card due on the 7th closing on the 28th shows, in February,
// the January invoice due 07/02; a card due on the 20th closing on the 13th
// shows the February invoice due 20/02.
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/creditCardInvoice.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const dir = mkdtempSync(join(tmpdir(), 'recta-credit-card-invoice-'));
const file = join(dir, 'creditCardInvoice.mjs');
writeFileSync(file, outputText);
const { invoiceMonthKeyForDueMonth, dueDateInSelectedMonth, invoiceDebt } = await import(file);

const feb2027 = new Date(2027, 1, 1);
const jan2027 = new Date(2027, 0, 1);
const inter = { dueDay: 7, closingDay: 28 };
const nubank = { dueDay: 20, closingDay: 13 };

// Due month -> closing (invoice) month, per card cycle.
assert.equal(invoiceMonthKeyForDueMonth(feb2027, inter), '2027-01');
assert.equal(invoiceMonthKeyForDueMonth(feb2027, nubank), '2027-02');
assert.equal(invoiceMonthKeyForDueMonth(jan2027, inter), '2026-12');
assert.equal(invoiceMonthKeyForDueMonth(jan2027, nubank), '2027-01');
// No closing day: same convention as the credit-cards screen (due next month).
assert.equal(invoiceMonthKeyForDueMonth(feb2027, { dueDay: 7 }), '2027-01');
// Due day equal to closing day still falls due the following month.
assert.equal(invoiceMonthKeyForDueMonth(feb2027, { dueDay: 10, closingDay: 10 }), '2027-01');

// Due date stays inside the selected month, clamped to its last day.
assert.equal(dueDateInSelectedMonth(feb2027, inter).getDate(), 7);
assert.equal(dueDateInSelectedMonth(feb2027, inter).getMonth(), 1);
assert.equal(dueDateInSelectedMonth(feb2027, nubank).getDate(), 20);
assert.equal(dueDateInSelectedMonth(feb2027, { dueDay: 31, closingDay: 24 }).getDate(), 28);
assert.equal(dueDateInSelectedMonth(feb2027, {}), null);

// Debt = invoice + projected, preferring the backend's totalWithProjected.
assert.deepEqual(
  invoiceDebt({ total: 220.35, projectedTotal: 178.01, totalWithProjected: 398.36 }),
  { invoiceTotal: 220.35, projectedTotal: 178.01, totalWithProjected: 398.36, hasProjected: true }
);
assert.equal(invoiceDebt({ total: 220.35, projectedTotal: 178.01 }).totalWithProjected, 398.36);
assert.equal(
  invoiceDebt({ total: 220.35, projectedTransactions: [{ amount: 100 }, { amount: '78.01' }] })
    .totalWithProjected,
  398.36
);
// Older backend without projected fields: plain invoice total, no breakdown.
assert.deepEqual(invoiceDebt({ total: 681.87 }), {
  invoiceTotal: 681.87,
  projectedTotal: 0,
  totalWithProjected: 681.87,
  hasProjected: false,
});
assert.equal(invoiceDebt({ total: 0 }).totalWithProjected, 0);
assert.equal(invoiceDebt(null).totalWithProjected, 0);
// Overpaid invoice never shows as negative debt.
assert.equal(invoiceDebt({ total: -50, totalWithProjected: -50 }).totalWithProjected, 0);

console.log('credit card invoice checks passed');
