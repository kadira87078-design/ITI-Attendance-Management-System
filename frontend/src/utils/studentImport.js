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
  deviceUserId: ['deviceuserid', 'deviceid', 'deviceno', 'etimeTrackLite'.toLowerCase()],
  phone: ['phone', 'phonenumber', 'mobilenumber', 'mobile', 'contactnumber', 'contact', 'telephone'],
  address: ['address', 'homeaddress'],
  dateOfBirth: ['dateofbirth', 'dob', 'birthdate'],
  admissionDate: ['admissiondate', 'dateofadmission', 'admission'],
  parentGuardianName: [
    'parentguardianname',
    'parentguardian',
    'guardianname',
    'guardian',
    'parentname',
    'parent'
  ],
  parentGuardianPhone: [
    'parentguardianphone',
    'parentguardianphonenumber',
    'guardianphone',
    'parentphone',
    'guardianphonenumber'
  ]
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
const levenshtein = (a, b) => {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length];
};

export const normalizeImportDate = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return excelSerialToIso(value);
  }
  const text = String(value).trim();
  if (!text) return '';
  if (/^\d{4,6}(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    // Day serials for plausible institute dates fall in this range; a bare
    // short number is not a date the user meant.
    if (serial > 20000 && serial < 80000) return excelSerialToIso(serial);
    return null;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const dmy = /^(\d{2})[-/.](\d{2})[-/.](\d{4})$/.exec(text);
  let y;
  let m;
  let d;
  if (iso) {
    [, y, m, d] = iso.map(Number);
  } else if (dmy) {
    [, d, m, y] = dmy.map(Number);
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${y}-${pad(m)}-${pad(d)}`;
};

const excelSerialToIso = (serial) => {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  // Excel day 1 is 1899-12-31 (with the fictitious 1900 leap day); the
  // 1899-12-30 epoch gives correct results for modern dates.
  const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
  if (Number.isNaN(dt.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

/** Loose phone check: digits, +, spaces, dashes, parentheses; 7-15 digits. */
export const isLoosePhoneValid = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return true;
  if (!/^\+?[0-9\s\-()]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
};

// Column order used by the Single-student tab and its paste helper. The
// paste helper accepts exactly this order (tab-separated from Excel/Sheets,
// or a single CSV row).
export const SINGLE_IMPORT_FIELDS = [
  'name',
  'rollNumber',
  'tradeId',
  'batchId',
  'status',
  'username',
  'email',
  'deviceUserId',
  'phone',
  'address',
  'dateOfBirth',
  'admissionDate',
  'parentGuardianName',
  'parentGuardianPhone'
];

export const SINGLE_IMPORT_HEADERS = [
  'Name',
  'Roll Number',
  'Trade',
  'Batch',
  'Status',
  'Username',
  'Email',
  'Device User ID',
  'Phone',
  'Address',
  'Date of Birth',
  'Admission Date',
  'Parent/Guardian Name',
  'Parent/Guardian Phone'
];

/**
 * Parse one pasted row (tab-separated Excel/Sheets paste, or a single CSV
 * row) into a single-student form object keyed by SINGLE_IMPORT_FIELDS.
 * Only the values present are assigned; the rest stay blank.
 */
export const parsePastedRow = (text) => {
  const raw = String(text || '').replace(/\s+$/, '');
  if (!raw.trim()) return {};
  let cells;
  if (raw.includes('\t')) {
    cells = raw.split(/\t/).map((value) => value.trim());
  } else {
    const rows = parseCsvText(raw.split(/\r?\n/)[0]);
    cells = (rows[0] || []).map((value) => String(value).trim());
  }
  const out = {};
  SINGLE_IMPORT_FIELDS.forEach((field, index) => {
    if (cells[index] !== undefined) out[field] = cells[index];
  });
  return out;
};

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
  // Trade/Batch columns are optional: rows with neither import as
  // unassigned students (both must be provided together, or neither).
  const missing = ['name', 'rollNumber'].filter(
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
    const phone = cell(row, 'phone');
    const address = cell(row, 'address');
    const dateOfBirthRaw = cell(row, 'dateOfBirth');
    const admissionDateRaw = cell(row, 'admissionDate');
    const parentGuardianName = cell(row, 'parentGuardianName');
    const parentGuardianPhone = cell(row, 'parentGuardianPhone');

    const reasons = [];
    if (!name) reasons.push('Name is required.');
    if (!rollNumber) reasons.push('Roll number is required.');
    else if (!/^[0-9]+$/.test(rollNumber)) {
      reasons.push('Roll Number must contain digits only (0–9).');
    }
    if (Boolean(tradeRaw) !== Boolean(batchRaw)) {
      reasons.push('Trade and Batch must be provided together, or neither for an unassigned student.');
    }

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
      // Unassigned row (pair rule enforced above).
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
        // Suggest the closest trade so a typo (e.g. "Electrican") is fixable
        // without leaving the preview.
        let suggestion = null;
        let bestDistance = Infinity;
        for (const candidate of trades) {
          const keys = [candidate.code, candidate.tradeName, candidate.name, candidate.fullName];
          for (const key of keys) {
            const candidateKey = normKey(key);
            if (!candidateKey) continue;
            const distance = candidateKey.includes(tradeKey) || tradeKey.includes(candidateKey)
              ? 0
              : levenshtein(tradeKey, candidateKey);
            if (distance < bestDistance) {
              bestDistance = distance;
              suggestion = candidate;
            }
          }
        }
        const threshold = Math.max(2, Math.floor(tradeKey.length / 3));
        const hint =
          suggestion && bestDistance <= threshold
            ? ` Did you mean ${suggestion.code}${suggestion.name ? ` — ${suggestion.name}` : ''}?`
            : '';
        reasons.push(
          `Trade "${tradeRaw}" was not found. Use the trade code or exact trade name shown on the Trades page.${hint}`
        );
      }
    }

    let batch = null;
    if (!batchRaw) {
      // Unassigned row (pair rule enforced above).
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

    if (phone && !isLoosePhoneValid(phone)) {
      reasons.push('Invalid phone number. Use 7-15 digits, optionally starting with +.');
    }
    if (parentGuardianPhone && !isLoosePhoneValid(parentGuardianPhone)) {
      reasons.push('Invalid parent/guardian phone number. Use 7-15 digits, optionally starting with +.');
    }

    const dateOfBirth = normalizeImportDate(dateOfBirthRaw);
    if (dateOfBirth === null) {
      reasons.push(`Invalid date of birth "${dateOfBirthRaw}". Use YYYY-MM-DD.`);
    }
    const admissionDate = normalizeImportDate(admissionDateRaw);
    if (admissionDate === null) {
      reasons.push(`Invalid admission date "${admissionDateRaw}". Use YYYY-MM-DD.`);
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
            tradeId: trade ? trade.code : '',
            batchId: batch ? batch.id : '',
            status: backendStatus,
            ...(normalizedUsername ? { username: normalizedUsername } : {}),
            ...(emailRaw ? { email: emailRaw } : {}),
            ...(deviceUserId ? { deviceUserId } : {}),
            ...(phone ? { phone } : {}),
            ...(address ? { address } : {}),
            ...(dateOfBirth ? { dateOfBirth } : {}),
            ...(admissionDate ? { admissionDate } : {}),
            ...(parentGuardianName ? { parentGuardianName } : {}),
            ...(parentGuardianPhone ? { parentGuardianPhone } : {})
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

/**
 * Validate one Single-student form through the exact same pipeline as a
 * file row: when the form is pristine (all blank) the preview is empty
 * (no entry), otherwise it returns the one-entry preview (Ready /
 * Invalid / Duplicate) plus the student payload ready to send via
 * importStudents([student]).
 */
export const buildSingleImportPreview = (form, { trades = [], batches = [] } = {}) => {
  const values = SINGLE_IMPORT_FIELDS.map((field) => String(form?.[field] ?? ''));
  // Status defaults to "Active" in the form, so it does not count towards
  // "the user has started filling this in".
  const started = SINGLE_IMPORT_FIELDS.some(
    (field, index) => field !== 'status' && values[index].trim() !== ''
  );
  if (!started) {
    return { entries: [], readyStudents: [], summary: { total: 0, ready: 0, invalid: 0, duplicate: 0 } };
  }
  return buildImportPreview([SINGLE_IMPORT_HEADERS, values], { trades, batches });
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
  'Device User ID',
  'Phone',
  'Address',
  'Date of Birth',
  'Admission Date',
  'Parent/Guardian Name',
  'Parent/Guardian Phone'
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
    row.deviceUserId || '',
    row.phone || '',
    row.address || '',
    row.dateOfBirth || '',
    row.admissionDate || '',
    row.parentGuardianName || '',
    row.parentGuardianPhone || ''
  ]);
  return { headers: STUDENT_EXPORT_HEADERS, rows };
};

/**
 * Sample import file contents (header + one example row). The example
 * uses the first loaded trade/batch when available so it validates
 * against the current institute data.
 */
export const buildImportTemplateRows = (trades = [], batches = []) => {
  const headers = [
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
  ];
  const exampleTrade = trades[0]?.code || 'TRADE001';
  const exampleBatch = batches[0]?.name || batches[0]?.id || 'Batch Name';
  return [
    headers,
    [
      'Student Full Name',
      '001',
      exampleTrade,
      exampleBatch,
      'ACTIVE',
      '',
      '9876543210',
      '12, Example Street, Example City',
      '2005-01-15',
      '2024-07-01',
      'Parent Full Name',
      '9876543211'
    ]
  ];
};
