import { reject } from './validation.mjs';

export const qrLimit = 500000;
export const receiptLimit = 2000000;
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];

function sniff(bytes) {
  const hex = bytes.subarray(0, 8).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

export function decodeUpload(value, { pdf = false, limit = qrLimit } = {}) {
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4 + 96) reject(400, 'The file exceeds the upload limit.');
  const match = /^data:[^;,]{0,60};base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) reject(400, 'Choose a file to upload.');
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length || bytes.length > limit || bytes.toString('base64').replace(/=+$/, '') !== match[1].replace(/=+$/, '')) {
    reject(400, 'The file is invalid or exceeds the upload limit.');
  }
  const type = sniff(bytes);
  if (!imageTypes.includes(type) && !(pdf && type === 'application/pdf')) {
    reject(400, pdf ? 'Choose a JPG, PNG, WebP, or PDF receipt.' : 'Choose a valid JPG, PNG, or WebP QR image.');
  }
  return { type, bytes, data: 'data:' + type + ';base64,' + bytes.toString('base64') };
}
