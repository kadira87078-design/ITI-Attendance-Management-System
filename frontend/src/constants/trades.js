export const TRADES = [
  { code: 'RACS', short: 'RAC', level: 'SR', name: 'Senior Refrigeration & Air Conditioning' },
  { code: 'RACJ', short: 'RAC', level: 'JR', name: 'Junior Refrigeration & Air Conditioning' },
  { code: 'FITS', short: 'Fitter', level: 'SR', name: 'Senior Fitter' },
  { code: 'FITJ', short: 'Fitter', level: 'JR', name: 'Junior Fitter' },
  { code: 'ELSR', short: 'Electrician', level: 'SR', name: 'Senior Electrician' },
  { code: 'ELJR', short: 'Electrician', level: 'JR', name: 'Junior Electrician' },
  { code: 'ETSR', short: 'Electronic', level: 'SR', name: 'Senior Electronic' },
  { code: 'ETJR', short: 'Electronic', level: 'JR', name: 'Junior Electronic' },
  { code: 'LFTS', short: 'Lift', level: 'SR', name: 'Senior Lift Maintenance' },
  { code: 'LFTJ', short: 'Lift', level: 'JR', name: 'Junior Lift Maintenance' },
  { code: 'ITES', short: 'ITES', level: 'SR', name: 'Senior IT Enabled Services' },
  { code: 'ITEJ', short: 'ITES', level: 'JR', name: 'Junior IT Enabled Services' }
];

export const tradeByCode = (code) => TRADES.find((t) => t.code === code) || null;
export const tradeLabel = (code) => {
  const t = tradeByCode(code);
  return t ? `${t.short} – ${t.level}` : code;
};
