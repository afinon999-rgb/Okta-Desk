import {cafeDay} from './shared.js';

export const genders = {female:'Женский',male:'Мужской',other:'Другой'};

export function normalizeName(value) {
  return typeof value === 'string' ? value.trim().normalize('NFC').replace(/\s+/gu,' ') : '';
}

export function validFullName(value) {
  const name = normalizeName(value);
  return name.length <= 120 && /^\p{L}[\p{L}\p{M}.’'‐‑-]*(?: \p{L}[\p{L}\p{M}.’'‐‑-]*)+$/u.test(name);
}

export function validBirthDate(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < '0001-01-01' || day > cafeDay()) return false;
  const date = new Date(day+'T12:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,10) === day;
}
