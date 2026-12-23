// How the console says a time, an amount and a table.
import { h } from './app.js';

export const ago = (iso) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(min)) return '';
  return min < 1
    ? 'just now'
    : min < 60
      ? `${min} min ago`
      : min < 2880
        ? `${Math.round(min / 60)} h ago`
        : `${Math.round(min / 1440)} days ago`;
};
export const usd = (n) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : 'no price');
export const many = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
export const plain = (name) => name.replace(/[-_]+/g, ' ');
export const table = (heads, rows) =>
  h(
    'div',
    { class: 'scroll' },
    h(
      'table',
      {},
      h(
        'tr',
        {},
        heads.map((t) => h('th', { class: t.startsWith('#') ? 'n' : null }, t.replace('#', ''))),
      ),
      rows.map((r) =>
        h(
          'tr',
          {},
          r.map((c, i) => h('td', { class: heads[i].startsWith('#') ? 'n' : null }, c)),
        ),
      ),
    ),
  );
