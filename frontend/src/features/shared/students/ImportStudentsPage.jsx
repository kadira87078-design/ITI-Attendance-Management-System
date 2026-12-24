import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Upload, RotateCcw, FileSpreadsheet } from 'lucide-react';
import { Button } from '../../../components/common/Button';
import { DataTable } from '../../../components/common/DataTable';
import {
  parseStudentImportFile,
  buildImportPreview,
  importStudents
} from '../../../services/studentImport';

const MAX_ROWS = 1000;

const EMPTY_PREVIEW = {
  validRows: [],
  invalidRows: [],
  summary: { total: 0, valid: 0, invalid: 0, duplicates: 0 }
};

const PREVIEW_COLUMNS = [
  { key: 'rowNumber', label: 'Row' },
  { key: 'name', label: 'Name' },
  { key: 'rollNumber', label: 'Roll Number' },
  { key: 'email', label: 'Email' },
  { key: 'phone', label: 'Phone' },
  { key: 'tradeId', label: 'Trade', render: (r) => r.tradeId || '—' },
  { key: 'batchId', label: 'Batch', render: (r) => r.batchId || '—' },
  { key: 'status', label: 'Status' },
  { key: 'username', label: 'Username', render: (r) => r.username || '—' }
];

const INVALID_COLUMNS = [
  { key: 'rowNumber', label: 'Row' },
  { key: 'rollNumber', label: 'Roll Number', render: (r) => r.rollNumber || '—' },
  { key: 'errorsText', label: 'Errors' }
];

const RESULT_COLUMNS = [
  { key: 'rowNumber', label: 'Row' },
  { key: 'name', label: 'Name' },
  { key: 'rollNumber', label: 'Roll Number' },
  { key: 'statusLabel', label: 'Result' },
  { key: 'reason', label: 'Details', render: (r) => r.reason || '—' }
];

const STATUS_LABELS = {
  created: 'Created',
  updated: 'Updated',
  duplicate: 'Duplicate',
  invalid: 'Invalid',
  failed: 'Failed'
};

export const ImportStudentsPage = () => {
  const fileInputRef = useRef(null);
  const [mode, setMode] = useState('create');
  const [fileName, setFileName] = useState('');
  const [parsing, setParsing] = useState(false);
  const [preview, setPreview] = useState(EMPTY_PREVIEW);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [importResult, setImportResult] = useState(null);

  const tooManyRows = preview.validRows.length > MAX_ROWS;

  const resetAll = () => {
    setFileName('');
    setPreview(EMPTY_PREVIEW);
    setError('');
    setNotice('');
    setImportResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (e) => {
    const file = e.target.files && e.target.files[0];
    // Allow selecting the same file again after clearing/resetting.
    if (!file) return;
    setError('');
    setNotice('');
    setImportResult(null);
    setPreview(EMPTY_PREVIEW);
    setFileName('');
    setParsing(true);
    try {
      const rows = await parseStudentImportFile(file);
      const nextPreview = buildImportPreview(rows);
      setFileName(file.name);
      setPreview(nextPreview);
    } catch (err) {
      setError(err && err.message ? err.message : 'Could not read the file.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } finally {
      setParsing(false);
    }
  };

  const handleImport = async () => {
    if (preview.validRows.length === 0) {
      setError('No valid student rows to import.');
      return;
    }
    if (preview.validRows.length > MAX_ROWS) {
      setError(`Maximum ${MAX_ROWS} students per import. Split the file into smaller batches.`);
      return;
    }
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const result = await importStudents(preview.validRows, mode);
      setImportResult(result || { results: [], summary: {} });
    } catch (err) {
      const message = err && err.message ? err.message : 'Import failed. Please try again.';
      setError(`Import failed: ${message}`);
    } finally {
      setImporting(false);
    }
  };

  const invalidTableRows = useMemo(
    () =>
      preview.invalidRows.map((row, index) => ({
        id: `invalid-${row.rowNumber}-${index}`,
        rowNumber: row.rowNumber,
        rollNumber: row.rollNumber,
        errorsText: row.errors.join(' ')
      })),
    [preview.invalidRows]
  );

  const resultRows = useMemo(() => {
    if (!importResult) return [];
    const results = Array.isArray(importResult.results) ? importResult.results : [];
    return results.map((res, position) => {
      const source = preview.validRows[res.index] || {};
      const status = res.status || 'failed';
      return {
        id: `result-${res.index}-${position}`,
        rowNumber: source.rowNumber || '',
        name: source.name || '—',
        rollNumber: res.rollNumber || source.rollNumber || '',
        statusLabel: STATUS_LABELS[status] || status,
        reason: res.reason || ''
      };
    });
  }, [importResult, preview.validRows]);

  const resultSummary = importResult && importResult.summary ? importResult.summary : null;

  // Where "View students" should land: the first trade if every imported row
  // shares one trade, otherwise the default Students view.
  const studentsLink = useMemo(() => {
    const trades = new Set(preview.validRows.map((row) => row.tradeId || ''));
    if (trades.size === 1) {
      const [onlyTrade] = Array.from(trades);
      if (onlyTrade) return `/students?trade=${encodeURIComponent(onlyTrade)}`;
    }
    return '/students';
  }, [preview.validRows]);

  return (
    <div>
      <div className="page-head">
        <h1>Import Students</h1>
        <p>
          Upload an Excel (.xlsx, .xls) or CSV file to bulk-create or update student accounts.
          Rows are previewed and validated before anything is imported.
        </p>
      </div>

      {error && (
        <div className="error-banner" role="alert" style={{ marginBottom: 14 }}>
          {error}
        </div>
      )}
      {notice && (
        <div
          className="error-banner"
          role="status"
          style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454', marginBottom: 14 }}
        >
          {notice}
        </div>
      )}

      <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
        <h3 className="section-title">1. Import mode</h3>
        <p className="section-sub">
          <strong>Create new</strong> adds every row as a new student and reports rows that already
          exist. <strong>Upsert</strong> updates students that already have the same roll number,
          and creates the rest.
        </p>
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="radio"
              name="import-mode"
              value="create"
              checked={mode === 'create'}
              onChange={() => setMode('create')}
              disabled={importing}
            />
            <span>Create new students only</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="radio"
              name="import-mode"
              value="upsert"
              checked={mode === 'upsert'}
              onChange={() => setMode('upsert')}
              disabled={importing}
            />
            <span>Upsert (update existing by roll number)</span>
          </label>
        </div>
      </div>

      <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
        <h3 className="section-title">2. Choose a file</h3>
        <p className="section-sub">
          Expected columns: <strong>Name</strong>, <strong>Roll Number</strong>,{' '}
          <strong>Email</strong> (optional), <strong>Phone</strong> (optional) and optionally Trade, Batch,
          Status (ACTIVE / INACTIVE / SUSPENDED), Username. Extra columns are ignored.
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
          <label htmlFor="import-students-file" style={{ fontWeight: 600, fontSize: 13 }}>
            Student file (.xlsx, .xls, .csv)
          </label>
          <input
            id="import-students-file"
            ref={fileInputRef}
            className="input"
            style={{ maxWidth: 360 }}
            type="file"
            accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
            onChange={handleFileChange}
            disabled={parsing || importing}
          />
          {(fileName || preview.summary.total > 0 || importResult) && (
            <Button onClick={resetAll} disabled={importing} title="Clear the selected file and results">
              <RotateCcw size={14} /> Reset
            </Button>
          )}
        </div>
        {parsing && (
          <p style={{ margin: '12px 0 0', color: 'var(--muted)' }}>Reading file…</p>
        )}
      </div>

      {fileName && preview.summary.total > 0 && (
        <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
          <h3 className="section-title">
            <FileSpreadsheet size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />
            3. Preview — {fileName}
          </h3>
          <p className="section-sub" style={{ marginBottom: 12 }}>
            Rows in file: <strong>{preview.summary.total}</strong> · Valid:{' '}
            <strong>{preview.summary.valid}</strong> · Invalid:{' '}
            <strong>{preview.summary.invalid}</strong> · Duplicates in file:{' '}
            <strong>{preview.summary.duplicates}</strong>
          </p>

          {tooManyRows && (
            <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>
              Maximum {MAX_ROWS} students per import. This file has {preview.validRows.length} valid
              rows — split it into smaller files.
            </div>
          )}

          {preview.invalidRows.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <h4 style={{ margin: '0 0 8px' }}>Rows that will not be imported</h4>
              <DataTable
                columns={INVALID_COLUMNS}
                rows={invalidTableRows}
                emptyMessage="No invalid rows"
              />
            </div>
          )}

          {preview.validRows.length > 0 ? (
            <div>
              <h4 style={{ margin: '0 0 8px' }}>
                Valid rows ({preview.validRows.length})
              </h4>
              <DataTable
                columns={PREVIEW_COLUMNS}
                rows={preview.validRows.map((row) => ({
                  ...row,
                  id: `valid-${row.rowNumber}`
                }))}
                emptyMessage="No valid rows"
              />
            </div>
          ) : (
            <p style={{ color: 'var(--muted)' }}>
              No valid rows were found. Fix the errors above and choose the file again.
            </p>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
            <Button
              variant="primary"
              onClick={handleImport}
              disabled={importing || preview.validRows.length === 0 || tooManyRows}
            >
              <Upload size={15} />
              {importing
                ? 'Importing…'
                : `Import ${preview.validRows.length} student${preview.validRows.length === 1 ? '' : 's'}${
                    mode === 'upsert' ? ' (Upsert)' : ''
                  }`}
            </Button>
          </div>
        </div>
      )}

      {importResult && resultSummary && (
        <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
          <h3 className="section-title">4. Import result</h3>
          <p className="section-sub" style={{ marginBottom: 12 }}>
            Total processed: <strong>{resultSummary.total ?? resultRows.length}</strong> · Created:{' '}
            <strong>{resultSummary.created ?? 0}</strong> · Updated:{' '}
            <strong>{resultSummary.updated ?? 0}</strong> · Duplicate:{' '}
            <strong>{resultSummary.duplicate ?? 0}</strong> · Invalid:{' '}
            <strong>{resultSummary.invalid ?? 0}</strong> · Failed:{' '}
            <strong>{resultSummary.failed ?? 0}</strong>
          </p>

          {resultRows.length > 0 && (
            <DataTable
              columns={RESULT_COLUMNS}
              rows={resultRows}
              emptyMessage="No results returned"
            />
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
            <Link className="btn btn-primary" to={studentsLink}>
              View students
            </Link>
            <Button onClick={resetAll}>Import another file</Button>
          </div>
        </div>
      )}
    </div>
  );
};
