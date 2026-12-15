import { useCallback, useEffect, useState } from 'react';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { Loader } from '../../../components/common/Loader';
import { Button } from '../../../components/common/Button';
import { fmtDate } from '../../../utils/dateUtils';

export const AuditLogsPage = () => {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await callFunction('listAuditLogs', {});
      setLogs(data.logs || []);
    } catch (err) {
      setLoadError(err.message || 'Could not load audit logs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const columns = [
    {
      key: 'createdAt',
      label: 'Time',
      sortable: true,
      render: (row) => (row.createdAt ? fmtDate(String(row.createdAt).slice(0, 10)) : '—')
    },
    { key: 'action', label: 'Action', sortable: true },
    { key: 'actorUid', label: 'Actor', sortable: true },
    { key: 'targetUid', label: 'Target', sortable: true },
    {
      key: 'details',
      label: 'Details',
      render: (row) => {
        const text = row.details ? JSON.stringify(row.details) : '';
        return <span title={text}>{text.length > 90 ? `${text.slice(0, 90)}…` : text}</span>;
      }
    }
  ];

  return (
    <div>
      <div className="page-head">
        <h1>Audit Logs</h1>
        <p>Administrative activity (latest 200) · read-only</p>
      </div>
      {loadError && (
        <div className="error-banner" role="alert">
          {loadError}
          <Button size="sm" onClick={load} style={{ marginLeft: 8 }}>Retry</Button>
        </div>
      )}
      <div className="card">
        {loading ? (
          <Loader label="Loading audit logs…" />
        ) : (
          <DataTable columns={columns} rows={logs} emptyMessage="No audit logs found" />
        )}
      </div>
    </div>
  );
};
