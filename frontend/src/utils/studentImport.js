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
  deviceUserId: ['deviceuserid', 'deviceid']
};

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

  rows.slice(1).forEach((row, offset) => {
    const rowNumber = offset + 2; // header is spreadsheet row 1
    if (row.every((value) => String(value ?? '').trim() === '')) return;

    const name = cell(row, 'name');
    const rollNumber = cell(row, 'rollNumber').toUpperCase();
    const tradeRaw = cell(row, 'tradeId');
    const batchRaw = cell(row, 'batchId');
    const statusRaw = cell(row, 'status');
    const deviceUserId = cell(row, 'deviceUserId');

    const reasons = [];
    if (!name) reasons.push('Name is required.');
    if (!rollNumber) reasons.push('Roll number is required.');

    let trade = null;
    if (!tradeRaw) {
      reasons.push('Trade is required.');
    } else {
      trade =
        trades.find((t) => t.code.toUpperCase() === tradeRaw.toUpperCase()) ||
        trades.find((t) => t.name.toLowerCase() === tradeRaw.toLowerCase()) ||
        null;
      if (!trade) reasons.push(`Trade "${tradeRaw}" was not found.`);
    }

    let batch = null;
    if (!batchRaw) {
      reasons.push('Batch is required.');
    } else {
      batch =
        batches.find((b) => b.id === batchRaw) ||
        batches.find((b) => b.name.toLowerCase() === batchRaw.toLowerCase()) ||
        null;
      if (!batch) reasons.push(`Batch "${batchRaw}" was not found.`);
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

    let previewStatus = 'ready';
    let reason = '';
    if (reasons.length > 0) {
      previewStatus = 'invalid';
      reason = reasons.join(' ');
    } else if (seenRolls.has(rollNumber)) {
      previewStatus = 'duplicate';
      reason = `Duplicate roll number within file (first seen on row ${seenRolls.get(rollNumber)}).`;
    }
    if (rollNumber && !seenRolls.has(rollNumber)) {
      seenRolls.set(rollNumber, rowNumber);
    }

    const student =
      previewStatus === 'ready'
        ? {
            name,
            rollNumber,
            tradeId: trade.code,
            batchId: batch.id,
            status: backendStatus,
            ...(deviceUserId ? { deviceUserId } : {})
          }
        : null;

    entries.push({
      rowNumber,
      name,
      rollNumber,
      tradeId: trade ? trade.code : tradeRaw,
      batchId: batch ? batch.id : batchRaw,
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
