// Projected recurring launch checks (node scripts/test-projected-recurring.mjs):
// - "Launch on due date (pending)" executes with date = projection date, paid = false
// - "Settle today (paid)" executes with date = today, paid = true
// - every locale defines both action labels and both success messages
// - the modal offers both actions and the page launches through the payload helper
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const transpile = (relativePath) =>
  ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dir = mkdtempSync(join(process.cwd(), 'scripts', '.tmp-projected-recurring-'));
try {
  writeFileSync(join(dir, 'categoryFilter.mjs'), transpile('../src/utils/categoryFilter.ts'));
  const projected = transpile('../src/utils/projectedRecurring.ts').replace(
    /from\s+['"]\.\/categoryFilter['"]/g,
    "from './categoryFilter.mjs'",
  );
  writeFileSync(join(dir, 'projectedRecurring.mjs'), projected);
  const { projectedLaunchPayload } = await import(join(dir, 'projectedRecurring.mjs'));

  const projection = { recurringTransactionId: 'rule-1', date: '2027-01-10' };
  const today = '2026-12-30';

  // Organize ahead: real transaction on the due date, still pending.
  assert.deepEqual(projectedLaunchPayload(projection, 'dueDatePending', today), {
    recurringId: 'rule-1',
    date: '2027-01-10',
    paid: false,
  });
  // Settle now: real transaction dated today, already paid.
  assert.deepEqual(projectedLaunchPayload(projection, 'todayPaid', today), {
    recurringId: 'rule-1',
    date: '2026-12-30',
    paid: true,
  });
  // A projection date carrying a time part still lands on its calendar day.
  assert.equal(
    projectedLaunchPayload({ ...projection, date: '2027-01-10T03:00:00.000Z' }, 'dueDatePending', today).date,
    '2027-01-10',
  );

  // Every locale defines both actions and both outcomes, and the old single
  // "Launch now" label is gone.
  const locales = ['pt-BR', 'en-US', 'es-ES', 'fr-FR', 'ja-JP', 'ru-RU', 'zh-CN', 'ar-SA'];
  for (const locale of locales) {
    const dict = JSON.parse(readFileSync(new URL(`../src/i18n/${locale}.json`, import.meta.url), 'utf8'));
    for (const key of [
      'projectedLaunchOnDueDate',
      'projectedLaunchTodayPaid',
      'projectedLaunched',
      'projectedLaunchedPending',
      'projectedLaunchHint',
      'projectedLaunchHintNoDay',
    ]) {
      assert.equal(typeof dict[key], 'string', `${locale} missing ${key}`);
      assert.ok(dict[key].length > 0, `${locale} empty ${key}`);
    }
    assert.equal(dict.projectedLaunchNow, undefined, `${locale} still has projectedLaunchNow`);
    assert.ok(dict.projectedLaunchHint.includes('{day}'), `${locale} hint lost {day}`);
  }

  // Wiring: modal offers both modes (only when it can launch — the
  // next-occurrence rule stays in canLaunch/launchFirstDate), page executes
  // through the helper so date/paid cannot drift from the tested payload.
  const modal = readFileSync(new URL('../src/components/transactions/ProjectedTransactionModal.tsx', import.meta.url), 'utf8');
  assert.ok(modal.includes("onLaunch(projection, 'todayPaid')"), 'modal missing todayPaid action');
  assert.ok(modal.includes("onLaunch(projection, 'dueDatePending')"), 'modal missing dueDatePending action');
  assert.ok(modal.includes('launchFirstDate'), 'modal lost the next-occurrence rule');
  const page = readFileSync(new URL('../src/pages/Transactions.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes('projectedLaunchPayload(projection, mode,'), 'page does not use the payload helper');

  console.log('test-projected-recurring: ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
