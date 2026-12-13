import { Search } from 'lucide-react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';

export const SearchBar = ({ value, onChange, placeholder = 'Search…' }) => (
  <div className="search-wrap">
    <Search size={16} aria-hidden="true" />
    <input
      className="input"
      type="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
    />
  </div>
);

export const Pagination = ({ page, totalPages, onChange, info }) => {
  if (totalPages <= 1 && !info) return null;
  const pages = [];
  for (let i = 1; i <= totalPages; i++) pages.push(i);
  return (
    <div className="pagination">
      <span className="p-info">{info}</span>
      <div className="p-btns">
        <button
          type="button"
          className="page-btn"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
          aria-label="Previous page"
        >
          ‹
        </button>
        {pages.map((p) => (
          <button
            key={p}
            type="button"
            className={`page-btn${p === page ? ' active' : ''}`}
            onClick={() => onChange(p)}
            aria-label={`Page ${p}`}
            aria-current={p === page ? 'page' : undefined}
          >
            {p}
          </button>
        ))}
        <button
          type="button"
          className="page-btn"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
          aria-label="Next page"
        >
          ›
        </button>
      </div>
    </div>
  );
};

export const SortIcon = ({ active, dir }) => {
  if (!active) return <ChevronsUpDown size={13} style={{ verticalAlign: -2, opacity: 0.5 }} />;
  return dir === 'asc' ? (
    <ArrowUp size={13} style={{ verticalAlign: -2 }} />
  ) : (
    <ArrowDown size={13} style={{ verticalAlign: -2 }} />
  );
};
