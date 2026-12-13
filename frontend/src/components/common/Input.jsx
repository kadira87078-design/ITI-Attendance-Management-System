export const Input = ({ label, error, id, ...props }) => {
  const fieldId = id || props.name;
  return (
    <div>
      {label && (
        <label className="field" htmlFor={fieldId}>
          {label}
        </label>
      )}
      <input id={fieldId} className="input" {...props} />
      {error && <div className="field-error">{error}</div>}
    </div>
  );
};

export const Select = ({ label, error, id, children, ...props }) => {
  const fieldId = id || props.name;
  return (
    <div>
      {label && (
        <label className="field" htmlFor={fieldId}>
          {label}
        </label>
      )}
      <select id={fieldId} className="input" {...props}>
        {children}
      </select>
      {error && <div className="field-error">{error}</div>}
    </div>
  );
};

export const Textarea = ({ label, error, id, ...props }) => {
  const fieldId = id || props.name;
  return (
    <div>
      {label && (
        <label className="field" htmlFor={fieldId}>
          {label}
        </label>
      )}
      <textarea id={fieldId} className="input" rows={props.rows || 3} {...props} />
      {error && <div className="field-error">{error}</div>}
    </div>
  );
};
