import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildImportPreview,
  buildImportTemplateRows,
  buildSingleImportPreview,
  buildStudentExportRows,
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

  it('validates the optional Email column and carries valid addresses through', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch', 'Email'],
        ['Good Mail', 'S20', 'T1', 'B_T1', 'good@example.edu'],
        ['Bad Mail', 'S21', 'T1', 'B_T1', 'not-an-email']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.summary.invalid, 1);
    assert.equal(preview.readyStudents[0].email, 'good@example.edu');
    assert.match(preview.entries[1].reason, /Invalid email address/);
  });

  it('matches a trade by its short name when fullName differs (mapped trade shape)', () => {
    // mapTrade output: `name` holds fullName, short name is in `tradeName`.
    const mappedTrades = [
      {
        code: 'ELC',
        name: 'Electrician Two Year Programme',
        tradeName: 'Electrician',
        fullName: 'Electrician Two Year Programme'
      }
    ];
    const mappedBatches = [{ id: 'BATCH_A', name: 'Batch A', tradeId: 'ELC' }];
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Test Student', 'S9601', 'Electrician', 'Batch A'],
        ['Spaced Student', 'S9602', '  electrician ', 'batch  a']
      ],
      { trades: mappedTrades, batches: mappedBatches }
    );
    assert.equal(preview.summary.ready, 2);
    assert.equal(preview.readyStudents[0].tradeId, 'ELC');
    assert.equal(preview.readyStudents[0].batchId, 'BATCH_A');
    assert.equal(preview.readyStudents[1].rollNumber, 'S9602');
  });

  it('reports missing trades/batches clearly when none exist yet', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Test Student', 'S9601', 'Electrician', 'Batch A']
      ],
      { trades: [], batches: [] }
    );
    assert.equal(preview.summary.invalid, 1);
    assert.match(preview.entries[0].reason, /No trades exist yet/);
    assert.match(preview.entries[0].reason, /No batches exist yet/);
  });

  it('reports an empty file', () => {
    assert.equal(buildImportPreview([], { trades: TRADES, batches: BATCHES }).error, 'The file is empty.');
    assert.match(
      buildImportPreview([[]], { trades: TRADES, batches: BATCHES }).error,
      /Missing required column/
    );
  });
});

describe('buildStudentExportRows', () => {
  it('maps all export columns including UID and device user ID', () => {
    const { headers, rows } = buildStudentExportRows(
      [
        {
          name: 'Alice A',
          rollNumber: 'S1',
          tradeId: 'T1',
          batchId: 'B_T1',
          attendanceStatus: 'Present',
          status: 'Active',
          email: 'student-s1@iti.edu',
          uid: 'u1',
          deviceUserId: 'D1'
        }
      ],
      BATCHES
    );
    assert.deepEqual(headers.slice(0, 2), ['Name', 'Roll Number']);
    assert.ok(headers.includes('Student ID'));
    assert.ok(headers.includes('Device User ID'));
    assert.equal(rows[0][3], 'Batch T1');
    assert.equal(rows[0][7], 'u1');
    assert.equal(rows[0][8], 'D1');
  });
});

describe('buildSingleImportPreview', () => {
  it('returns an empty preview for an untouched form', () => {
    const preview = buildSingleImportPreview(
      { name: '', rollNumber: '', tradeId: '', batchId: '', status: 'Active' },
      { trades: TRADES, batches: BATCHES }
    );
    assert.deepEqual(preview.entries, []);
    assert.equal(preview.readyStudents.length, 0);
    assert.equal(preview.summary.total, 0);
  });

  it('validates a filled single form through the shared pipeline', () => {
    const preview = buildSingleImportPreview(
      {
        name: 'Single Student',
        rollNumber: 's7777',
        tradeId: 'BRWS1',
        batchId: 'BRWS_BATCH_ONE',
        status: 'Active',
      },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.readyStudents[0].rollNumber, 'S7777');
    assert.equal(preview.readyStudents[0].tradeId, 'BRWS1');
    assert.equal(preview.readyStudents[0].batchId, 'BRWS_BATCH_ONE');
  });

  it('flags a missing trade as invalid', () => {
    const preview = buildSingleImportPreview(
      { name: 'No Trade', rollNumber: 'S8888', tradeId: '', batchId: '', status: 'Active' },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 0);
    assert.equal(preview.summary.invalid, 1);
  });
});

describe('buildImportTemplateRows', () => {
  it('produces headers plus an example row from the first trade/batch', () => {
    const rows = buildImportTemplateRows(TRADES, BATCHES);
    assert.deepEqual(rows[0], ['Name', 'Roll Number', 'Trade', 'Batch', 'Status', 'Email']);
    assert.equal(rows[1][2], 'BRWS1');
    assert.equal(rows[1][3], 'BRWS Batch One');
  });
});
