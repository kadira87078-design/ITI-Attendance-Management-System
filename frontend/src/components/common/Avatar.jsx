export const Avatar = ({ name = '?', size }) => {
  const initials = name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
  return (
    <span className={`avatar${size === 'lg' ? ' lg' : ''}`} aria-hidden="true">
      {initials || '?'}
    </span>
  );
};
