export const StatCard = ({ label, value, sub, accent }) => (
  <div className="card stat-card">
    <div className="s-label">{label}</div>
    <div className="s-value" style={accent ? { color: accent } : undefined}>
      {value}
    </div>
    {sub && <div className="s-sub">{sub}</div>}
  </div>
);
