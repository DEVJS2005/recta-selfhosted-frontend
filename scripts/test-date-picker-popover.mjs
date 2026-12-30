// DatePicker popover checks (node scripts/test-date-picker-popover.mjs)
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/components/date-picker/popoverPosition.ts', import.meta.url),
  'utf8',
);
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

const dir = mkdtempSync(join(process.cwd(), 'scripts', '.tmp-date-picker-popover-'));
try {
  writeFileSync(join(dir, 'popoverPosition.mjs'), transpiled);
  const { getDatePickerPopoverPosition } = await import(
    join(dir, 'popoverPosition.mjs')
  );

  // Mobile dashboard regression: the trigger starts after the period menu,
  // so anchoring a 320px calendar to it used to cut off Saturday / "Limpar".
  const mobile = getDatePickerPopoverPosition({
    triggerLeft: 76,
    triggerTop: 300,
    triggerBottom: 340,
    viewportWidth: 390,
    viewportHeight: 844,
  });
  assert.equal(mobile.width, 320);
  assert.equal(76 + mobile.left, 54); // 390 - 320 - 16px gutter
  assert.equal(76 + mobile.left + mobile.width, 374);
  assert.equal(mobile.placement, 'below');

  // Narrow phones shrink the calendar instead of overflowing.
  const narrow = getDatePickerPopoverPosition({
    triggerLeft: 76,
    triggerTop: 300,
    triggerBottom: 340,
    viewportWidth: 320,
    viewportHeight: 640,
  });
  assert.equal(narrow.width, 288);
  assert.equal(76 + narrow.left, 16);
  assert.equal(76 + narrow.left + narrow.width, 304);

  // A trigger at the left edge keeps the usual alignment.
  const leftEdge = getDatePickerPopoverPosition({
    triggerLeft: 16,
    triggerTop: 100,
    triggerBottom: 140,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  assert.deepEqual(
    [leftEdge.left, leftEdge.width, leftEdge.placement],
    [0, 320, 'below'],
  );

  // Near the bottom, flip above when there is more room there.
  const flipped = getDatePickerPopoverPosition({
    triggerLeft: 16,
    triggerTop: 700,
    triggerBottom: 740,
    viewportWidth: 390,
    viewportHeight: 844,
  });
  assert.equal(flipped.placement, 'above');
  assert.equal(flipped.maxHeight, 684);

  // The component must actually use the clamped position and fluid cells;
  // fixed 36px day cells overflow a 288px calendar.
  const datePicker = readFileSync(
    new URL('../src/components/DatePicker.tsx', import.meta.url),
    'utf8',
  );
  assert.match(datePicker, /getDatePickerPopoverPosition/);
  assert.doesNotMatch(datePicker, /w-\[calc\(100vw-2rem\)\] sm:w-80/);
  const grid = readFileSync(
    new URL('../src/components/date-picker/CalendarGrid.tsx', import.meta.url),
    'utf8',
  );
  assert.match(grid, /h-9 w-full min-w-0/);
  assert.doesNotMatch(grid, /h-9 w-9/);

  console.log('date-picker-popover: ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
