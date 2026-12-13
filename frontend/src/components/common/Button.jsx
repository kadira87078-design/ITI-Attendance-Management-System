export const Button = ({ variant = 'default', size, className = '', ...props }) => {
  const cls = [
    'btn',
    variant === 'primary' ? 'btn-primary' : '',
    variant === 'danger' ? 'btn-danger' : '',
    size === 'sm' ? 'btn-sm' : '',
    className
  ]
    .filter(Boolean)
    .join(' ');
  return <button type="button" className={cls} {...props} />;
};
