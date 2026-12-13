export const Donut = ({ percent, size = 150, stroke = 16, color = '#5ee0a0', track = 'rgba(255,255,255,0.22)', centerLabel, centerSub, darkTrack }) => {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, percent || 0));
  const dash = (clamped / 100) * c;
  return (
    <div className="donut-wrap" style={{ width: size, height: size }} role="img" aria-label={`${clamped}%`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} stroke={darkTrack || track} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          stroke={color}
          strokeDasharray={`${dash} ${c}`}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="donut-center">
        <div className="dc-v">{centerLabel ?? `${clamped}%`}</div>
        {centerSub && <div className="dc-l">{centerSub}</div>}
      </div>
    </div>
  );
};

export const DonutLegend = ({ items }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    {items.map((it) => (
      <div key={it.label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
        <span className="lg-dot" style={{ background: it.color }} />
        <span style={{ flex: 1, color: '#41597a' }}>{it.label}</span>
        <strong style={{ color: 'var(--navy)' }}>{it.value}</strong>
      </div>
    ))}
  </div>
);
