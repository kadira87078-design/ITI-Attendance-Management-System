import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mergeTradeCollections, tradeCodeKey } from '../src/utils/trades.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');

describe('Phase 2 trade collection merge (canonical trades + legacy Trades)', () => {
  it('keeps canonical entries and appends legacy-only trades', () => {
    const merged = mergeTradeCollections(
      [{ id: 'ELEC', code: 'ELEC', name: 'Electrician' }],
      [
        { id: 'PP', code: 'PP', name: 'Python' },
        { id: 'VV', code: 'VV', name: 'Legacy Electrician Trade' }
      ]
    );
    assert.deepEqual(merged.map((t) => t.code), ['ELEC', 'PP', 'VV']);
  });

  it('canonical wins on duplicate codes (case-insensitive)', () => {
    const merged = mergeTradeCollections(
      [{ id: 'TESTT', code: 'TESTT', name: 'Canonical Test Trade' }],
      [{ id: 'TESTT', code: 'testt', name: 'Legacy Test Trade' }]
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].name, 'Canonical Test Trade');
  });

  it('drops entries without a usable code/id and tolerates empty sides', () => {
    assert.deepEqual(mergeTradeCollections([], []), []);
    assert.deepEqual(mergeTradeCollections([{ name: 'no code' }], [{ id: 'X1' }]).map((t) => t.id), ['X1']);
    assert.equal(tradeCodeKey({ code: ' elec ' }), 'ELEC');
    assert.equal(tradeCodeKey({}), '');
  });
});

describe('Phase 2 tradeService wiring', () => {
  it('reads canonical trades, best-effort legacy Trades, merged', () => {
    const src = read('src/services/tradeService.js');
    assert.ok(src.includes('CANONICAL_TRADE_COLLECTION'));
    assert.ok(src.includes('LEGACY_TRADE_COLLECTION'));
    assert.ok(src.includes('mergeTradeCollections(canonicalTrades, legacyTrades)'));
    // Legacy read is non-fatal (rules may deny capital collection).
    assert.ok(src.includes('} catch {\n        legacyTrades = [];'));
  });

  it('enrollment counts are non-fatal and never hide the list', () => {
    const src = read('src/services/tradeService.js');
    assert.ok(src.includes('Enrollment counts are enrichment only'));
    assert.ok(src.includes("} catch {\n        // Non-fatal by design: counts fall back to 0 for every trade."));
  });
});

describe('Phase 2 dropdown decoupling (Teacher + Student)', () => {
  it('AssignmentsPage loads trades independently and refetches before the modal', () => {
    const src = read('src/features/shared/assignments/AssignmentsPage.jsx');
    assert.ok(src.includes('Promise.allSettled'));
    assert.ok(src.includes('const refreshTrades = useCallback'));
    assert.ok(src.includes('await refreshTrades();\n    setShowTeacherForm(true);'));
    assert.ok(src.includes('onClick={openTeacherForm}'));
    assert.ok(src.includes('trades={trades}'));
    assert.ok(src.includes('Retry trades'));
  });

  it('TeacherFormModal shows loading/error/empty trade states', () => {
    const src = read('src/features/shared/teachers/TeacherFormModal.jsx');
    assert.ok(src.includes('tradesLoading'));
    assert.ok(src.includes('tradesError'));
    assert.ok(src.includes('No trades available yet. Add a trade first.'));
    assert.ok(src.includes('Loading trades…'));
  });

  it('StudentsPage loads trades independently and refetches before create/edit', () => {
    const src = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(src.includes('Promise.allSettled'));
    assert.ok(src.includes('const refreshTrades = useCallback'));
    assert.ok(src.includes('await refreshTrades();\n    // Default to unassigned'));
    assert.ok(src.includes('await refreshTrades();\n    setEditing(row.uid);'));
    assert.ok(src.includes('Retry trades'));
    assert.ok(src.includes('No trades available yet. Add a trade first.'));
  });
});
