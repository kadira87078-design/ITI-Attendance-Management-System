import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildImportPreview,
  buildImportTemplateRows,
  buildSingleImportPreview,
  buildStudentExportRows,
  normalizeImportDate,
  parseCsvText,
  parsePastedRow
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
        ['Alice A', '9002', 'BRWS1', 'BRWS Batch One']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.readyStudents[0].rollNumber, '9002');
    assert.equal(preview.readyStudents[0].batchId, 'BRWS_BATCH_ONE');
    assert.equal(preview.readyStudents[0].status, 'ACTIVE');
    assert.equal(preview.readyStudents[0].rowNumber, 2);
  });

  it('flags unknown trade and batch and batch/trade mismatch as invalid', () => {
    const preview = buildImportPreview(
      [
        ['name', 'rollnumber', 'tradeid', 'batchid'],
        ['Bob', '1', 'NOPE', 'BRWS_BATCH_ONE'],
        ['Cat', '2', 'T1', 'BRWS_BATCH_ONE']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 2);
    assert.match(preview.entries[0].reason, /Trade "NOPE" was not found/);
    assert.match(preview.entries[1].reason, /does not belong/);
  });

  it('flags within-file duplicate roll numbers', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll', 'Trade', 'Batch'],
        ['A', '10', 'T1', 'B_T1'],
        ['B', '10', 'T1', 'B_T1']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.summary.duplicate, 1);
    assert.equal(preview.entries[1].previewStatus, 'duplicate');
  });

  it('rejects a file missing required columns', () => {
    const preview = buildImportPreview([['Name', 'Trade'], ['A', 'T1']], {
      trades: TRADES,
      batches: BATCHES
    });
    assert.match(preview.error, /Missing required column.*roll number/);
  });

  it('accepts rows without trade/batch columns as unassigned', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number'],
        ['Una Signed', '777']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.readyStudents[0].tradeId, '');
    assert.equal(preview.readyStudents[0].batchId, '');
  });

  it('rejects non-numeric roll numbers with a digits-only message', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Bad Roll', '12A', 'T1', 'B_T1']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 1);
    assert.match(preview.entries[0].reason, /digits only/);
  });

  it('skips fully empty rows', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['', '', '', ''],
        ['A', '1', 'T1', 'B_T1']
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
        ['Good Mail', '20', 'T1', 'B_T1', 'good@example.edu'],
        ['Bad Mail', '21', 'T1', 'B_T1', 'not-an-email']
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
        ['Test Student', '9601', 'Electrician', 'Batch A'],
        ['Spaced Student', '9602', '  electrician ', 'batch  a']
      ],
      { trades: mappedTrades, batches: mappedBatches }
    );
    assert.equal(preview.summary.ready, 2);
    assert.equal(preview.readyStudents[0].tradeId, 'ELC');
    assert.equal(preview.readyStudents[0].batchId, 'BATCH_A');
    assert.equal(preview.readyStudents[1].rollNumber, '9602');
  });

  it('reports missing trades/batches clearly when none exist yet', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Test Student', '9601', 'Electrician', 'Batch A']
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
          rollNumber: '1',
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
        rollNumber: '7777',
        tradeId: 'BRWS1',
        batchId: 'BRWS_BATCH_ONE',
        status: 'Active',
      },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.readyStudents[0].rollNumber, '7777');
    assert.equal(preview.readyStudents[0].tradeId, 'BRWS1');
    assert.equal(preview.readyStudents[0].batchId, 'BRWS_BATCH_ONE');
  });

  it('accepts missing trade+batch as an unassigned student', () => {
    const preview = buildSingleImportPreview(
      { name: 'No Trade', rollNumber: '8888', tradeId: '', batchId: '', status: 'Active' },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.ready, 1);
    assert.equal(preview.summary.invalid, 0);
    assert.equal(preview.readyStudents[0].tradeId, '');
    assert.equal(preview.readyStudents[0].batchId, '');
  });
});

describe('buildImportTemplateRows', () => {
  it('produces headers plus an example row from the first trade/batch', () => {
    const rows = buildImportTemplateRows(TRADES, BATCHES);
    assert.deepEqual(rows[0], [
      'Name',
      'Roll Number',
      'Trade',
      'Batch',
      'Status',
      'Email',
      'Phone',
      'Address',
      'Date of Birth',
      'Admission Date',
      'Parent/Guardian Name',
      'Parent/Guardian Phone'
    ]);
    assert.equal(rows[1][2], 'BRWS1');
    assert.equal(rows[1][3], 'BRWS Batch One');
    // The example row itself must pass the preview pipeline.
    const preview = buildImportPreview(rows, { trades: TRADES, batches: BATCHES });
    assert.equal(preview.summary.ready, 1);
  });
});

describe('profile columns, dates and phones', () => {
  const profileHeaders = [
    'Name',
    'Roll Number',
    'Trade',
    'Batch',
    'dob',
    'Admission',
    'Guardian',
    'parent_phone',
    'mobile',
    'address'
  ];

  it('accepts a one-data-row file and carries profile fields through (aliases included)', () => {
    const preview = buildImportPreview(
      [
        profileHeaders,
        [
          'Profile Student',
          '30',
          'T1',
          'B_T1',
          '15-01-2005',
          '01/07/2024',
          'Guardian Name',
          '9876543211',
          '+91 98765 43210',
          '1 Example Road'
        ]
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.total, 1);
    assert.equal(preview.summary.ready, 1);
    const student = preview.readyStudents[0];
    assert.equal(student.dateOfBirth, '2005-01-15');
    assert.equal(student.admissionDate, '2024-07-01');
    assert.equal(student.parentGuardianName, 'Guardian Name');
    assert.equal(student.parentGuardianPhone, '9876543211');
    assert.equal(student.phone, '+91 98765 43210');
    assert.equal(student.address, '1 Example Road');
  });

  it('flags invalid dates as invalid rows, not ready', () => {
    const preview = buildImportPreview(
      [
        profileHeaders,
        ['Bad Date', '31', 'T1', 'B_T1', '2024-13-40', '', '', '', '', '']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 1);
    assert.match(preview.entries[0].reason, /Invalid date of birth/);
  });

  it('flags invalid phones as invalid rows', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch', 'Phone', 'Parent/Guardian Phone'],
        ['Bad Phone', '32', 'T1', 'B_T1', 'abc-def', '123']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 1);
    assert.match(preview.entries[0].reason, /Invalid phone number/);
    assert.match(preview.entries[0].reason, /parent\/guardian phone/);
  });

  it('suggests the closest trade for a near-miss trade name', () => {
    const preview = buildImportPreview(
      [
        ['Name', 'Roll Number', 'Trade', 'Batch'],
        ['Typo Student', '33', 'Browser Trade on', 'B_T1']
      ],
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(preview.summary.invalid, 1);
    assert.match(preview.entries[0].reason, /Did you mean/);
  });
});

describe('normalizeImportDate', () => {
  it('accepts ISO and day-first formats and Excel serials', () => {
    assert.equal(normalizeImportDate('2005-01-15'), '2005-01-15');
    assert.equal(normalizeImportDate('15-01-2005'), '2005-01-15');
    assert.equal(normalizeImportDate('15/01/2005'), '2005-01-15');
    assert.equal(normalizeImportDate(45306), '2024-01-15');
    assert.equal(normalizeImportDate('45306'), '2024-01-15');
    assert.equal(normalizeImportDate(''), '');
    assert.equal(normalizeImportDate('31-02-2005'), null);
    assert.equal(normalizeImportDate('not-a-date'), null);
  });
});

describe('single-student import', () => {
  it('parses a tab-separated pasted row in Single-import column order', () => {
    const parsed = parsePastedRow(
      [
        'Paste Student',
        '40',
        'T1',
        'B_T1',
        'ACTIVE',
        'pastestudent',
        'paste@example.edu',
        'DEV40',
        '9876543210',
        '2 Paste Lane',
        '2005-02-20',
        '2024-07-01',
        'Paste Guardian',
        '9876543212'
      ].join('\t')
    );
    assert.equal(parsed.name, 'Paste Student');
    assert.equal(parsed.rollNumber, '40');
    assert.equal(parsed.username, 'pastestudent');
    assert.equal(parsed.dateOfBirth, '2005-02-20');
    assert.equal(parsed.parentGuardianPhone, '9876543212');
  });

  it('builds a one-entry preview from the single form through the file pipeline', () => {
    const empty = buildSingleImportPreview(
      { name: '', rollNumber: '', tradeId: '', batchId: '', status: 'Active' },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(empty.entries.length, 0);

    const ready = buildSingleImportPreview(
      {
        name: 'Single Student',
        rollNumber: '41',
        tradeId: 'T1',
        batchId: 'B_T1',
        status: 'Active',
        username: '',
        email: '',
        deviceUserId: 'DEV41',
        phone: '9876543210',
        address: '',
        dateOfBirth: '2005-03-01',
        admissionDate: '',
        parentGuardianName: '',
        parentGuardianPhone: ''
      },
      { trades: TRADES, batches: BATCHES }
    );
    assert.equal(ready.entries.length, 1);
    assert.equal(ready.entries[0].previewStatus, 'ready');
    assert.equal(ready.readyStudents[0].rollNumber, '41');
    assert.equal(ready.readyStudents[0].deviceUserId, 'DEV41');
    assert.equal(ready.readyStudents[0].dateOfBirth, '2005-03-01');
  });
});
