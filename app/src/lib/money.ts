export const toCents = (dollars: string) => Math.round(parseFloat(dollars) * 100);
export const fmt = (cents: number, currency = 'USD') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
