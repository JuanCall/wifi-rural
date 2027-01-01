export const PLAN_DAYS = [1, 3, 14, 30];
export const DEFAULT_PRICES = { 1: 5, 3: 10, 14: 25, 30: 40 };
export const GRACE_MINUTES = 10;

export function normalizeMac(value) {
  const hex = String(value || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (hex.length !== 12) return '';
  return hex.match(/.{2}/g).join(':');
}

export function isMac(mac) {
  return /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(mac || '');
}

// Month key used to allow one grace per MAC per month. Uses UTC so it matches
// the server clock that firestore.rules checks (request.time).
export function currentCycle(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function money(value) {
  return `S/ ${Number(value || 0).toFixed(2)}`;
}

export function fmtDate(value) {
  const date = value?.toDate ? value.toDate() : value instanceof Date ? value : null;
  if (!date) return '—';
  return date.toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function statusOf(house, now = Date.now()) {
  if (!house) return 'vencida';
  if (house.status === 'cut') return 'cortada';
  if (house.status === 'active' && house.expiresAt?.toMillis?.() > now) return 'activa';
  return 'vencida';
}
