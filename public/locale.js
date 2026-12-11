import urdu from './urdu.js?v=2';

const labelsByCase = new Map(Object.entries(urdu).filter(([source]) => !source.includes('{}'))
  .map(([source, target]) => [source.toLowerCase(), target]));

const templates = Object.entries(urdu).filter(([source]) => source.includes('{}')).map(([source, target]) => {
  const parts = source.split('{}');
  const pattern = new RegExp('^' + parts.map(part => part.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')).join('(.+?)') + '$', 'u');
  return { pattern, target, specificity: parts.join('').length };
}).sort((a, b) => b.specificity - a.specificity);

const months = {
  Jan: 'جنوری', Feb: 'فروری', Mar: 'مارچ', Apr: 'اپریل', May: 'مئی', Jun: 'جون',
  Jul: 'جولائی', Aug: 'اگست', Sep: 'ستمبر', Oct: 'اکتوبر', Nov: 'نومبر', Dec: 'دسمبر'
};
function urduDates(value) {
  return value.replace(/\b(\d{1,2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{4})(?:,\s*(\d{1,2}:\d{2})\s*(am|pm))?\b/g,
    (_, day, month, year, time, period) => day + ' ' + months[month] + '، ' + year +
      (time ? '، ' + time + ' ' + (period === 'am' ? 'قبل دوپہر' : 'بعد دوپہر') : ''));
}

export function translate(value, language) {
  if (language !== 'ur' || typeof value !== 'string' || !value.trim()) return value;
  const text = value.trim().replace(/\s+/gu, ' ');
  const exact = Object.hasOwn(urdu, text) ? urdu[text] : undefined;
  if (exact) return value.replace(value.trim(), () => exact);
  for (const { pattern, target } of templates) {
    const match = text.match(pattern);
    if (match) return urduDates(value.replace(value.trim(), () => target.replace(/\{(\d+)(:t)?\}/g, (_, index, localize) => {
      const part = match[Number(index) + 1];
      return localize ? labelsByCase.get(part.toLowerCase()) ?? translate(part, language) : part;
    })));
  }
  return urduDates(value);
}

export function savedLanguage() {
  return document.cookie.split(';').some(cookie => cookie.trim() === 'storecore_language=ur') ? 'ur' : 'en';
}

const originals = new WeakMap();
const attributes = ['aria-label', 'placeholder', 'title', 'alt'];
const preserve = '[data-literal], [translate="no"], script, style, pre, [aria-hidden="true"]';

function localizeValue(owner, key, current, language) {
  let values = originals.get(owner);
  if (!values) { values = new Map(); originals.set(owner, values); }
  const prior = values.get(key);
  const original = prior?.localized === current ? prior.original : current;
  const localized = translate(original, language);
  values.set(key, { original, localized });
  return localized;
}

export function localize(root, language) {
  const updateText = node => {
    const parent = node.parentElement;
    if (!parent || parent.tagName === 'TEXTAREA' || parent.closest(preserve) || !node.data.trim()) return;
    if (parent.tagName === 'OPTION' && /^[a-f0-9-]{36}$/i.test(parent.value)) return;
    const value = localizeValue(node, 'text', node.data, language);
    if (value !== node.data) node.data = value;
  };
  const updateAttributes = node => {
    if (node.closest(preserve)) return;
    for (const key of attributes) {
      const current = node.getAttribute(key);
      if (current === null) continue;
      const value = localizeValue(node, key, current, language);
      if (value !== current) node.setAttribute(key, value);
    }
  };
  if (root.nodeType === Node.TEXT_NODE) return updateText(root);
  if (root.nodeType !== Node.ELEMENT_NODE || root.closest(preserve)) return;
  updateAttributes(root);
  for (const node of root.querySelectorAll('[aria-label], [placeholder], [title], [alt]')) updateAttributes(node);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) updateText(node);
}
