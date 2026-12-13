/**
 * Pure CSV parsing + student-import row validation.
 *
 * No Firebase/browser imports here so this logic is unit-testable with
 * Node's built-in test runner. XLSX parsing happens in the page (dynamic
 * import of the `xlsx` package) and feeds the same row pipeline.
 */

export const parseCsvText = (text) => {
  const input = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n') {
      endRow();
    } else if (ch === '\r') {
      if (input[i + 1] !== '\n') endRow();
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) endRow();
  return rows;
};

const HEADER_ALIASES = {
  name: ['name', 'studentname', 'fullname', 'student'],
  rollNumber: ['rollnumber', 'rollno', 'roll'],
  tradeId: ['tradeid', 'trade', 'tradecode'],
  batchId: ['batchid', 'batch', 'batchname'],
  status: ['status'],
  username: ['username', 'userid', 'loginid'],
  email: ['email', 'emailaddress', 'studentemail'],
  deviceUserId: ['deviceuserid', 'deviceid']
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeHeader = (value) =>
  String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const VALID_STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

/**
 * Validate parsed rows (header row + data rows of strings) against the
 * currently loaded trades/batches. Returns either { error } for a
 * structurally unusable file, or preview entries for every data row:
 * { entries, readyStudents, summary } where each entry is
 * { rowNumber, name, rollNumber, tradeId, batchId, previewStatus, reason, student }
 * and previewStatus is 'ready' | 'invalid' | 'duplicate'.
 */
export const buildImportPreview = (rows, { trades = [], batches = [] } = {}) => {
  if (!rows || rows.length === 0) return { error: 'The file is empty.' };

  const headers = rows[0].map(normalizeHeader);
  const columnIndex = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const idx = headers.findIndex((h) => aliases.includes(h));
    if (idx >= 0) columnIndex[field] = idx;
  }
  const missing = ['name', 'rollNumber', 'tradeId', 'batchId'].filter(
    (field) => !(field in columnIndex)
  );
  if (missing.length > 0) {
    const labels = {
      name: 'name',
      rollNumber: 'roll number',
      tradeId: 'trade',
      batchId: 'batch'
    };
    return {
      error: `Missing required column(s): ${missing.map((f) => labels[f]).join(', ')}.`
    };
  }

  const cell = (row, field) => {
    const idx = columnIndex[field];
    return idx === undefined ? '' : String(row[idx] ?? '').trim();
  };

  const entries = [];
  const seenRolls = new Map();
  const seenUsernames = new Map();

  rows.slice(1).forEach((row, offset) => {
    const rowNumber = offset + 2; // header is spreadsheet row 1
    if (row.every((value) => String(value ?? '').trim() === '')) return;

    const name = cell(row, 'name');
    const rollNumber = cell(row, 'rollNumber').toUpperCase();
    const tradeRaw = cell(row, 'tradeId');
    const batchRaw = cell(row, 'batchId');
    const statusRaw = cell(row, 'status');
    const emailRaw = cell(row, 'email');
    const usernameRaw = cell(row, 'username');
    const normalizedUsername = usernameRaw.toLowerCase();
    const deviceUserId = cell(row, 'deviceUserId');

    const reasons = [];
    if (!name) reasons.push('Name is required.');
    if (!rollNumber) reasons.push('Roll number is required.');

    // Match against the same loaded Trades/Batches records the UI shows.
    // Trades are matched by code, short name (tradeName) or full name —
    // mapTrade puts fullName into `name`, so all aliases must be checked.
    // Comparison is case-insensitive with whitespace collapsed, so Excel
    // values like "  electrician " or "Batch  A" still resolve.
    const normKey = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const tradeKey = normKey(tradeRaw);
    const batchKey = normKey(batchRaw);

    let trade = null;
    if (!tradeRaw) {
      reasons.push('Trade is required.');
    } else if (!trades.length) {
      reasons.push('No trades exist yet. Create a trade first, then import students.');
    } else {
      trade =
        trades.find((t) => normKey(t.code) === tradeKey) ||
        trades.find((t) => normKey(t.tradeName) === tradeKey) ||
        trades.find((t) => normKey(t.name) === tradeKey) ||
        trades.find((t) => normKey(t.fullName) === tradeKey) ||
        null;
      if (!trade) {
        reasons.push(
          `Trade "${tradeRaw}" was not found. Use the trade code or exact trade name shown on the Trades page.`
        );
      }
    }

    let batch = null;
    if (!batchRaw) {
      reasons.push('Batch is required.');
    } else if (!batches.length) {
      reasons.push('No batches exist yet. Create a batch first, then import students.');
    } else {
      batch =
        batches.find((b) => normKey(b.id) === batchKey) ||
        batches.find((b) => normKey(b.name) === batchKey) ||
        null;
      if (!batch) {
        reasons.push(
          `Batch "${batchRaw}" was not found. Use the batch ID or exact batch name shown on the Batches page.`
        );
      }
    }

    if (trade && batch && batch.tradeId && batch.tradeId !== trade.code) {
      reasons.push('Batch does not belong to the selected trade.');
    }

    let backendStatus = 'ACTIVE';
    if (statusRaw) {
      const normalized = statusRaw.toUpperCase();
      if (VALID_STATUSES.includes(normalized)) {
        backendStatus = normalized;
      } else {
        reasons.push(`Invalid status "${statusRaw}".`);
      }
    }

    // Email is optional in the file: login emails are generated from the
    // roll number by the backend, but a supplied address must be valid.
    if (emailRaw && !EMAIL_REGEX.test(emailRaw)) {
      reasons.push('Invalid email address.');
    }

    if (usernameRaw && !/^[a-z0-9._-]{3,32}$/.test(normalizedUsername)) {
      reasons.push(
        'Invalid username. Use 3-32 lowercase letters, numbers, dot, underscore or hyphen.'
      );
    }

    let previewStatus = 'ready';
    let reason = '';
    if (reasons.length > 0) {
      previewStatus = 'invalid';
      reason = reasons.join(' ');
    } else if (seenRolls.has(rollNumber)) {
      previewStatus = 'duplicate';
      reason = `Duplicate roll number within file (first seen on row ${seenRolls.get(rollNumber)}).`;
    } else if (normalizedUsername && seenUsernames.has(normalizedUsername)) {
      previewStatus = 'duplicate';
      reason = `Duplicate username within file (first seen on row ${seenUsernames.get(normalizedUsername)}).`;
    }
    if (rollNumber && !seenRolls.has(rollNumber)) {
      seenRolls.set(rollNumber, rowNumber);
    }
    if (normalizedUsername && !seenUsernames.has(normalizedUsername)) {
      seenUsernames.set(normalizedUsername, rowNumber);
    }

    const student =
      previewStatus === 'ready'
        ? {
            name,
            rollNumber,
            tradeId: trade.code,
            batchId: batch.id,
            status: backendStatus,
            ...(normalizedUsername ? { username: normalizedUsername } : {}),
            ...(emailRaw ? { email: emailRaw } : {}),
            ...(deviceUserId ? { deviceUserId } : {})
          }
        : null;

    entries.push({
      rowNumber,
      name,
      rollNumber,
      tradeId: trade ? trade.code : tradeRaw,
      batchId: batch ? batch.id : batchRaw,
      email: emailRaw,
      username: normalizedUsername,
      previewStatus,
      reason,
      student
    });
  });

  const readyStudents = entries
    .filter((entry) => entry.previewStatus === 'ready')
    .map((entry) => ({ rowNumber: entry.rowNumber, ...entry.student }));

  return {
    entries,
    readyStudents,
    summary: {
      total: entries.length,
      ready: entries.filter((e) => e.previewStatus === 'ready').length,
      invalid: entries.filter((e) => e.previewStatus === 'invalid').length,
      duplicate: entries.filter((e) => e.previewStatus === 'duplicate').length
    }
  };
};

export const STUDENT_EXPORT_HEADERS = [
  'Name',
  'Roll Number',
  'Trade',
  'Batch',
  'Attendance',
  'Account status',
  'Email',
  'Student ID',
  'Device User ID'
];

/**
 * Build export rows (one array per student, aligned to
 * STUDENT_EXPORT_HEADERS) from service-mapped students merged with their
 * attendance status for the selected date. `batches` is the loaded batch
 * list ({id, name}); the batch NAME is exported (the importer accepts
 * both batch ID and batch name).
 */
export const buildStudentExportRows = (students, batches = []) => {
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));
  const rows = (students || []).map((row) => [
    row.name || '',
    row.rollNumber || row.roll || '',
    row.tradeId || '',
    batchById.get(row.batchId)?.name || row.batchId || '',
    row.attendanceStatus || 'No record',
    row.status || '',
    row.email || '',
    row.uid || row.id || '',
    row.deviceUserId || ''
  ]);
  return { headers: STUDENT_EXPORT_HEADERS, rows };
};

/**
 * Sample import file contents (header + one example row). The example
 * uses the first loaded trade/batch when available so it validates
 * against the current institute data.
 */
export const buildImportTemplateRows = (trades = [], batches = []) => {
  const headers = ['Name', 'Roll Number', 'Trade', 'Batch', 'Status', 'Email'];
  const exampleTrade = trades[0]?.code || 'TRADE001';
  const exampleBatch = batches[0]?.name || batches[0]?.id || 'Batch Name';
  return [headers, ['Student Full Name', 'ROLL001', exampleTrade, exampleBatch, 'ACTIVE', '']];
};
