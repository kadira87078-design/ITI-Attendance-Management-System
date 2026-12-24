import { callFunction } from './api';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Mirrors backend normalizePhoneNumber(): optional leading +, digits and common
// separators only; stored/compared as digits (7-15).
const PHONE_INPUT_REGEX = /^\+?[0-9\s().-]+$/;
// Mirrors backend USERNAME_REGEX after normalizeUsername() lowercases.
const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
const ROLL_REGEX = /^[0-9]+$/;
const STATUSES = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

// Spreadsheet column headers (normalized: lowercase, separators -> space) that
// map onto each backend import field. Unknown columns are ignored.
const HEADER_ALIASES = {
  name: ['name', 'student name', 'studentname', 'full name', 'fullname'],
  rollNumber: ['roll number', 'rollnumber', 'roll no', 'rollno', 'roll'],
  email: ['email', 'email address', 'emailaddress', 'e mail'],
  phone: [
    'phone',
    'phone number',
    'phonenumber',
    'mobile',
    'mobile number',
    'mobilenumber',
    'contact',
    'contact number',
    'contactnumber'
  ],
  tradeId: ['trade', 'trade id', 'tradeid', 'trade code', 'tradecode'],
  batchId: ['batch', 'batch id', 'batchid', 'batch code', 'batchcode'],
  status: ['status', 'account status', 'accountstatus'],
  username: ['username', 'user name', 'userid', 'user id']
};

const normalizeHeader = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_.\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const ALIAS_TO_FIELD = Object.entries(HEADER_ALIASES).reduce((acc, [field, aliases]) => {
  aliases.forEach((alias) => {
    acc[normalizeHeader(alias)] = field;
  });
  return acc;
}, {});

/**
 * Parse an Excel (.xlsx/.xls) or CSV file into canonical student row objects.
 * Required columns: Name, Roll Number, Email, Phone.
 * Optional columns: Trade, Batch, Status, Username.
 *
 * Returns an array of { rowNumber, name, rollNumber, email, phone, tradeId,
 * batchId, status, username } objects. `rowNumber` is the 1-based spreadsheet
 * row number for error reporting.
 */
export const parseStudentImportFile = async (file) => {
  if (!file) throw new Error('No file selected.');
  if (!/\.(xlsx|xls|csv)$/i.test(file.name || '')) {
    throw new Error('Unsupported file type. Please upload an .xlsx, .xls or .csv file.');
  }

  let XLSX;
  try {
    XLSX = await import('xlsx');
  } catch {
    throw new Error('The spreadsheet reader could not be loaded. Please refresh the page and try again.');
  }

  let workbook;
  try {
    const isCsv =
      /\.csv$/i.test(file.name || '') ||
      file.type === 'text/csv' ||
      file.type === 'application/csv';
    if (isCsv) {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      workbook = XLSX.read(text, { type: 'string' });
    } else {
      const buffer = await file.arrayBuffer();
      workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
    }
  } catch {
    throw new Error('Could not read the file. Make sure it is a valid Excel or CSV file.');
  }

  const sheetName = workbook.SheetNames && workbook.SheetNames[0];
  if (!sheetName) throw new Error('The workbook does not contain any sheets.');
  const sheet = workbook.Sheets[sheetName];

  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false
  });

  // Locate the header row (first non-empty row).
  const headerIndex = matrix.findIndex(
    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );
  if (headerIndex === -1) {
    throw new Error('No data found in the file. Expected a header row followed by at least one student row.');
  }

  const headerRow = matrix[headerIndex] || [];
  const columnFields = headerRow.map((cell) => ALIAS_TO_FIELD[normalizeHeader(cell)] || null);
  if (!columnFields.some(Boolean)) {
    throw new Error(
      'No recognized columns found. Expected headers such as Name, Roll Number, Email and Phone.'
    );
  }

  const rows = [];
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const rawRow = matrix[i] || [];
    const row = { rowNumber: i + 1 };
    let hasValue = false;
    columnFields.forEach((field, colIndex) => {
      if (!field) return;
      const value = String(rawRow[colIndex] ?? '').trim();
      if (value === '') return;
      hasValue = true;
      if (row[field] === undefined || row[field] === '') row[field] = value;
    });
    if (hasValue) rows.push(row);
  }

  if (rows.length === 0) {
    throw new Error('No student rows found below the header row.');
  }

  return rows;
};

/**
 * Validate a single canonical student row and return { errors, normalized }.
 * Required: name, rollNumber.
 * Optional: email, phone, tradeId, batchId, status, username.
 * (The backend requires a unique valid phone for every new account it provisions
 * if phone is provided; email is optional and validated when supplied).
 */
export const validateStudentRow = (row = {}) => {
  const errors = [];
  const normalized = {};

  const name = String(row.name ?? '').trim();
  if (!name) errors.push('Name is required.');
  else normalized.name = name;

  const roll = String(row.rollNumber ?? '').trim();
  if (!roll) errors.push('Roll number is required.');
  else if (!ROLL_REGEX.test(roll)) errors.push('Roll Number must contain digits only (0–9).');
  else normalized.rollNumber = roll.toUpperCase();

  const email = String(row.email ?? '').trim();
  if (email) {
    if (!EMAIL_REGEX.test(email)) errors.push('Invalid email address.');
    else normalized.email = email.toLowerCase();
  }

  const rawPhone = String(row.phone ?? '').trim();
  if (rawPhone) {
    if (!PHONE_INPUT_REGEX.test(rawPhone)) {
      errors.push(
        'Phone number may contain only digits, spaces, hyphens, dots, parentheses and an optional leading +.'
      );
    } else {
      const digits = rawPhone.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) {
        errors.push('Phone number must contain between 7 and 15 digits.');
      } else {
        normalized.phone = digits;
      }
    }
  }

  const tradeId = String(row.tradeId ?? '').trim();
  if (tradeId) normalized.tradeId = tradeId.toUpperCase();

  const batchId = String(row.batchId ?? '').trim();
  if (batchId) normalized.batchId = batchId;

  const statusRaw = String(row.status ?? '').trim().toUpperCase();
  if (!statusRaw) {
    normalized.status = 'ACTIVE';
  } else if (!STATUSES.includes(statusRaw)) {
    errors.push(
      `Invalid status "${String(row.status).trim()}". Allowed: ACTIVE, INACTIVE, SUSPENDED.`
    );
  } else {
    normalized.status = statusRaw;
  }

  const usernameRaw = String(row.username ?? '').trim().toLowerCase();
  if (usernameRaw) {
    if (!USERNAME_REGEX.test(usernameRaw)) {
      errors.push(
        'Username must be 3-32 characters using lowercase letters, numbers, dot, underscore or hyphen.'
      );
    } else {
      normalized.username = usernameRaw;
    }
  }

  return { errors, normalized };
};

/**
 * Validate every parsed row and flag duplicates within the file (roll number,
 * email, phone, username). Returns { validRows, invalidRows, summary }.
 */
export const buildImportPreview = (rows = []) => {
  const validRows = [];
  const invalidRows = [];
  const seenRolls = new Map();
  const seenEmails = new Map();
  const seenPhones = new Map();
  const seenUsernames = new Map();

  rows.forEach((row, index) => {
    const rowNumber = row && row.rowNumber ? row.rowNumber : index + 2;
    const rawRoll = String((row && row.rollNumber) ?? '').trim();
    const { errors, normalized } = validateStudentRow(row || {});

    if (errors.length > 0) {
      invalidRows.push({
        rowNumber,
        rollNumber: normalized.rollNumber || rawRoll,
        errors
      });
      return;
    }

    const duplicateErrors = [];
    const describe = (label, firstRow) =>
      `${label} duplicates row ${firstRow} within the file.`;

    if (seenRolls.has(normalized.rollNumber)) {
      duplicateErrors.push(describe('Roll number', seenRolls.get(normalized.rollNumber)));
    }
    if (normalized.email && seenEmails.has(normalized.email)) {
      duplicateErrors.push(describe('Email', seenEmails.get(normalized.email)));
    }
    if (normalized.phone && seenPhones.has(normalized.phone)) {
      duplicateErrors.push(describe('Phone number', seenPhones.get(normalized.phone)));
    }
    if (normalized.username && seenUsernames.has(normalized.username)) {
      duplicateErrors.push(describe('Username', seenUsernames.get(normalized.username)));
    }

    if (duplicateErrors.length > 0) {
      invalidRows.push({
        rowNumber,
        rollNumber: normalized.rollNumber,
        errors: duplicateErrors,
        duplicate: true
      });
      return;
    }

    seenRolls.set(normalized.rollNumber, rowNumber);
    if (normalized.email) seenEmails.set(normalized.email, rowNumber);
    if (normalized.phone) seenPhones.set(normalized.phone, rowNumber);
    if (normalized.username) seenUsernames.set(normalized.username, rowNumber);
    validRows.push({ ...normalized, rowNumber });
  });

  return {
    validRows,
    invalidRows,
    summary: {
      total: rows.length,
      valid: validRows.length,
      invalid: invalidRows.length,
      duplicates: invalidRows.filter((r) => r.duplicate).length
    }
  };
};

/**
 * Import validated students via the backend bulkImportStudents endpoint
 * (exposed as `importStudents`). Mode is `create` or `upsert`.
 * Returns { results, summary } from the backend.
 */
export const importStudents = async (students, mode = 'create') => {
  if (!Array.isArray(students) || students.length === 0) {
    throw new Error('No valid student rows to import.');
  }
  const payload = students.map((student) => {
    const row = {
      name: student.name,
      rollNumber: student.rollNumber,
      email: student.email,
      phone: student.phone
    };
    if (student.tradeId) row.tradeId = student.tradeId;
    if (student.batchId) row.batchId = student.batchId;
    if (student.status) row.status = student.status;
    if (student.username) row.username = student.username;
    return row;
  });
  const modeValue = mode === 'upsert' ? 'upsert' : 'create';
  const result = await callFunction('importStudents', { students: payload, mode: modeValue });
  return result || { results: [], summary: {} };
};
