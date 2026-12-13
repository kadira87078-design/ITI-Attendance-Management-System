export const Loader = ({ label = 'Loading…' }) => (
  <div role="status" aria-label={label}>
    <div className="spinner" />
    <p style={{ textAlign: 'center', color: 'var(--muted)', marginTop: 0 }}>{label}</p>
  </div>
);

export const EmptyState = ({ message = 'No matching records found' }) => (
  <div className="empty-state">{message}</div>
);
