export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function reject(status, message) { throw new AppError(status, message); }
export function field(value, label, max = 150, required = true) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((!result && required) || result.length > max) {
    reject(400, label + (required ? ' is required and' : '') + ' must be at most ' + max + ' characters.');
  }
  return result;
}
export function integer(value, label, min = 0, max = 1_000_000) {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') {
    reject(400, 'Enter a valid ' + label.toLowerCase() + '.');
  }
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) {
    reject(400, label + ' must be between ' + min + ' and ' + max + '.');
  }
  return result;
}
export function money(value, label = 'Amount', optionalZero = false) {
  const input = String(value ?? '').trim();
  if (optionalZero && !input) return 0;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(input)) reject(400, label + ' must be a non-negative amount with up to two decimal places.');
  const [whole, fraction = ''] = input.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
export function date(value, label, required = true) {
  const input = field(value, label, 10, required);
  if (!input) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) reject(400, 'Enter a valid ' + label.toLowerCase() + '.');
  const parsed = new Date(input + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== input) reject(400, 'Enter a valid ' + label.toLowerCase() + '.');
  return input;
}
export function email(value) {
  const result = field(value, 'Email', 254).toLowerCase();
  if (!/^\S+@[^\s@]+\.[^\s@]+$/.test(result) || result.split('@').length !== 2) reject(400, 'Enter a valid email address.');
  return result;
}
export function id(value, label = 'Record') {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    reject(400, label + ' is invalid.');
  }
  return value;
}
export function choice(value, allowed, label) {
  if (!allowed.includes(value)) reject(400, 'Select a valid ' + label.toLowerCase() + '.');
  return value;
}
export function selectRow(row, label) {
  if (!row) reject(404, label + ' was not found.');
  return row;
}
export const permissions = ['pos', 'sales', 'purchases', 'inventory', 'finance'];
export function normalizePermissions(value) {
  if (!Array.isArray(value) || value.some(item => !permissions.includes(item))) reject(400, 'Select valid staff permissions.');
  return permissions.filter(permission => value.includes(permission));
}
export function pageOf(rows, page, size) {
  return { items: rows.slice(0, size), page, more: rows.length > size };
}
export function todayAt(zone, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = name => parts.find(item => item.type === name).value;
  return part('year') + '-' + part('month') + '-' + part('day');
}
