// Zero-balance adjustment checks (node scripts/test-zero-balance.mjs)
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const transpile = (relativePath) =>
  ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dir = mkdtempSync(join(process.cwd(), 'scripts', '.tmp-zero-balance-'));
try {
  writeFileSync(join(dir, 'enums.mjs'), transpile('../src/lib/enums.ts'));
  writeFileSync(
    join(dir, 'zeroBalance.mjs'),
    transpile('../src/utils/zeroBalance.ts').replace(
      /from\s+['"]\.\.\/lib\/enums['"]/g,
      "from './enums.mjs'"
    )
  );
  const { zeroBalanceAdjustment, findZeroBalanceCategory, zeroBalanceAccountOptions, ZERO_BALANCE_CATEGORY_NAME, normalizeZeroBalanceName, isZeroBalanceCategoryName, isZeroBalanceTransaction, zeroBalanceCategoryTotals } =
    await import(join(dir, 'zeroBalance.mjs'));

  // Positive balance -> paid expense of the same amount.
  assert.deepEqual(zeroBalanceAdjustment(1256.82), {
    type: 'EXPENSE',
    amount: 1256.82,
    balance: 1256.82,
  });
  // Negative balance -> paid income of the absolute amount.
  assert.deepEqual(zeroBalanceAdjustment(-42.5), {
    type: 'INCOME',
    amount: 42.5,
    balance: -42.5,
  });
  // Already zero (to the cent) or invalid -> no adjustment, no duplicate.
  assert.equal(zeroBalanceAdjustment(0), null);
  assert.equal(zeroBalanceAdjustment(0.001), null);
  assert.equal(zeroBalanceAdjustment(Number.NaN), null);
  assert.equal(zeroBalanceAdjustment(Number.POSITIVE_INFINITY), null);
  // Cents rounding.
  assert.equal(zeroBalanceAdjustment(10.005).amount, 10.01);

  const categories = [
    { id: 'sys', name: ZERO_BALANCE_CATEGORY_NAME, type: 'EXPENSE', isSystem: true },
    { id: 'exp', name: ' zerar saldo ', type: 'EXPENSE', isSystem: false },
    { id: 'inc', name: 'Zerar saldo', type: 'INCOME', isSystem: false },
    { id: 'other', name: 'Mercado', type: 'EXPENSE', isSystem: false },
  ];
  assert.equal(findZeroBalanceCategory(categories, 'EXPENSE').id, 'exp');
  assert.equal(findZeroBalanceCategory(categories, 'INCOME').id, 'inc');
  assert.equal(findZeroBalanceCategory([], 'EXPENSE'), undefined);
  assert.equal(findZeroBalanceCategory(undefined, 'EXPENSE'), undefined);

  // Dashboard picker: credit/id-less excluded, zero/allocated disabled.
  const pickerAccounts = [
    { account: 'nubank', id: '1', name: 'Nubank', type: 'CHECKING', balance: 1256.82 },
    { account: 'caju', id: '2', name: 'Caju', type: 'CHECKING', balance: 0 },
    { account: 'reserva', id: '3', name: 'Reserva', type: 'SAVINGS', balance: 500, allocatedBalance: 100 },
    { account: 'card', id: '4', name: 'Cartao', type: 'CREDIT', balance: 681.87 },
    { account: 'noid', name: 'Sem id', type: 'CHECKING', balance: 10 },
  ];
  assert.deepEqual(
    zeroBalanceAccountOptions(pickerAccounts).map(({ account, status }) => [account, status]),
    [['nubank', 'ready'], ['caju', 'already-zero'], ['reserva', 'allocated']]
  );

  // Statistics exclusion: normalized custom category, CUSTOM id and totals.
  assert.equal(normalizeZeroBalanceName('  Zérar   SALDO '), 'zerar saldo');
  assert.equal(isZeroBalanceCategoryName(' zerar saldo '), true);
  assert.equal(isZeroBalanceCategoryName('CUSTOM:exp', categories), true);
  assert.equal(isZeroBalanceCategoryName('CUSTOM:other', categories), false);
  assert.equal(isZeroBalanceCategoryName('Mercado', categories), false);
  assert.equal(isZeroBalanceTransaction({ category: 'Zerar saldo', categoryName: 'CUSTOM:exp' }, categories), true);
  assert.equal(isZeroBalanceTransaction({ category: 'Mercado', categoryName: 'CUSTOM:other' }, categories), false);
  assert.deepEqual(zeroBalanceCategoryTotals([
    { name: 'CUSTOM:exp', receita: 0, despesa: 1256.82 },
    { name: 'Zerar saldo', receita: 42.5, despesa: 0 },
    { name: 'Mercado', receita: 0, despesa: 100 },
  ], categories), { income: 42.5, expense: 1256.82 });

  console.log('zero-balance: ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
