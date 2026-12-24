/** The words and buttons over the picture. Every text goes in as text, never as HTML, so no name or save can put code into the page. */
import type { SettingsPart } from './settings.ts';
import type { TextPart } from './text.ts';

type Say = (key: string, values?: Record<string, string | number>) => string;
export interface Choice {
  id: string;
  label: string;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

export function createUi(root: HTMLElement, say: Say) {
  const hud = el('div', 'kit-hud');
  const news = el('div', 'kit-news');
  news.setAttribute('role', 'status');
  const hint = el('div', 'kit-hint');
  root.append(hud, news, hint);
  const cells = new Map<string, HTMLElement>();
  let open: HTMLElement | null = null;

  return {
    root,
    say,
    /** A named line at the top: written only when it changed. */
    line(id: string, text: string): void {
      let cell = cells.get(id);
      if (!cell) {
        cell = el('span', `kit-line kit-${id}`);
        cells.set(id, cell);
        hud.append(cell);
      }
      if (cell.textContent !== text) cell.textContent = text;
    },
    hint(text: string): void {
      if (hint.textContent !== text) hint.textContent = text;
      hint.classList.toggle('on', Boolean(text));
    },
    /** A line that goes away by itself. */
    news(text: string, ms = 2600): void {
      const line = el('p', '', text);
      news.append(line);
      setTimeout(() => line.remove(), ms);
      while (news.childElementCount > 3) news.firstElementChild?.remove();
    },
    get asking() {
      return Boolean(open);
    },
    /** A card with buttons; the answer is the button's id. More elements go between the text and the buttons. */
    ask(title: string, text: string, choices: Choice[], more: HTMLElement[] = []): Promise<string> {
      open?.remove();
      const card = el('section', 'kit-card');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', title);
      card.append(el('h1', '', title));
      for (const p of text.split('\n').filter(Boolean)) card.append(el('p', '', p));
      card.append(...more);
      const row = el('div', 'kit-choices');
      card.append(row);
      const back = el('div', 'kit-back');
      back.append(card);
      root.append(back);
      open = back;
      return new Promise((done) => {
        choices.forEach((c, i) => {
          const b = el('button', i ? 'kit-button' : 'kit-button first', c.label);
          b.type = 'button';
          b.dataset.choice = c.id;
          b.onclick = () => {
            back.remove();
            if (open === back) open = null;
            document.querySelector<HTMLElement>('#game')?.focus({ preventScroll: true });
            done(c.id);
          };
          row.append(b);
          if (!i) b.focus({ preventScroll: true });
        });
      });
    },
  };
}
export type Ui = ReturnType<typeof createUi>;

/** The player's settings as rows of a card: only the ones whose module is on. */
export function settingRows(say: Say, settings: SettingsPart, text: TextPart | undefined, on: { audio: boolean; quality: boolean }): HTMLElement[] {
  const v = settings.values;
  const row = (key: string, field: HTMLElement) => {
    const l = el('label', 'kit-row');
    l.append(el('span', '', say(key)), field);
    return l;
  };
  const slider = (key: 'volume' | 'music' | 'effects') => {
    const i = Object.assign(el('input'), { type: 'range', min: '0', max: '1', step: '0.05', value: String(v[key]) });
    i.oninput = () => settings.set(key, Number(i.value));
    return row(`settings.${key}`, i);
  };
  const select = (key: string, now: string, options: [string, string][], pick: (value: string) => void) => {
    const s = el('select');
    for (const [value, label] of options) s.append(Object.assign(el('option', '', label), { value, selected: value === now }));
    s.onchange = () => pick(s.value);
    return row(key, s);
  };
  const calm = Object.assign(el('input'), { type: 'checkbox', checked: v.calm });
  calm.onchange = () => settings.set('calm', calm.checked);
  const rows: HTMLElement[] = [];
  if (on.audio) rows.push(slider('volume'), slider('music'), slider('effects'));
  if (on.quality)
    rows.push(select('settings.quality', v.quality, (['auto', 'low', 'medium', 'high'] as const).map((q) => [q, say(`quality.${q}`)]),
      (q) => settings.set('quality', q as typeof v.quality)));
  if (text && text.languages.length > 1)
    rows.push(select('settings.language', text.language, text.languages.map((l) => [l, new Intl.DisplayNames([l], { type: 'language' }).of(l) ?? l]),
      (l) => settings.set('language', l)));
  rows.push(row('settings.calm', calm));
  return rows;
}
