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
  const { zeroBalanceAdjustment, findZeroBalanceCategory, ZERO_BALANCE_CATEGORY_NAME } =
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

  console.log('zero-balance: ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
