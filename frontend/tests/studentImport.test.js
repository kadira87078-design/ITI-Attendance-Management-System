import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildImportPreview,
  parseCsvText
} from '../src/utils/studentImport.js';

const TRADES = [
  { code: 'BRWS1', name: 'Browser Trade One' },
  { code: 'T1', name: 'Trade One' }
];
const BATCHES = [
  { id: 'BRWS_BATCH_ONE', name: 'BRWS Batch One', tradeId: 'BRWS1' },
  { id: 'B_T1', name: 'Batch T1', tradeId: 'T1' }
];

describe('parseCsvText', () => {
  it('parses quoted commas, escaped quotes and CRLF', () => {
    const rows = parseCsvText('name,roll\r\n"Student, A",S1\r\n"Say ""hi""",S2\n');
    assert.deepEqual(rows, [
      ['name', 'roll'],
      ['Student, A', 'S1'],
      ['Say "hi"', 'S2']
    ]);
  });

  it('parses newlines inside quoted fields and strips BOM', () => {
    const rows = parseCsvText('\uFEFFa,b\n"x\ny",2');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['x\ny', '2']
    ]);
  });
});

describe('buildImportPreview', () => {
  it('accepts a valid row resolving trade by code and batch by name', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Alice A', 's9002', 'BRWS1', 'BRWS Batch One']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.readyStudents[0].rollNumber, 'S9002');
    assert.equal(preview.readyStudents[0].batchId, 'BRWS_BATCH_ONE');
    assert.equal(preview.readyStudents[0].status, 'ACTIVE');
    assert.equal(preview.readyStudents[0].rowNumber, 2);
  });

  it('flags unknown trade and batch and batch/trade mismatch as invalid', () => {
    const preview = buildImportPreview(
      [
        ['name', 'rollnumber', 'tradeid', 'batchid'],
        ['Bob', 'S1', 'NOPE', 'BRWS_BATCH_ONE'],
        ['Cat', 'S2', 'T1', 'BRWS_BATCH_ONE']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 2);
    assert.match(preview.entries[0].reason, /Trade "NOPE" was not found/);
    assert.match(preview.entries[1].reason, /does not belong/);
  });

  it('flags within-file duplicate roll numbers (case-insensitive)', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll', 'Trade', 'Batch'],
        ['A', 'S10', 'T1', 'B_T1'],
        ['B', 's10', 'T1', 'B_T1']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.summary.duplicate, 1);
    assert.equal(preview.entries[1].previewStatus, 'duplicate');
  });

  it('rejects a file missing required columns', () => {
    const preview = buildImportPreview([['Name', 'Roll'], ['A', 'S1']], {
      trades: TRADES,
      batches: BATCHES
    });
    assert.match(preview.error, /Missing required column/);
  });

  it('skips fully empty rows', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['', '', '', ''],
        ['A', 'S1', 'T1', 'B_T1']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.total, 1);
    assert.equal(preview.entries[0].rowNumber, 3);
  });
});
