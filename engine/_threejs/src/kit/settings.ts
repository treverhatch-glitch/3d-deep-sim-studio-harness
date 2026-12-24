/** What a player chose, kept between visits: sound, picture, language, calm motion, text size. A value that is not valid is the usual one. */
export interface Settings {
  volume: number;
  music: number;
  effects: number;
  quality: 'auto' | 'low' | 'medium' | 'high';
  language: string;
  calm: boolean;
  textSize: number;
}
export const USUAL: Settings = { volume: 0.8, music: 0.7, effects: 1, quality: 'auto', language: '', calm: false, textSize: 1 };

const share = (v: unknown, usual: number) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : usual);

/** Any text a browser kept, as settings that can be used. */
export function clean(raw: unknown, usual: Settings = USUAL): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    volume: share(r.volume, usual.volume),
    music: share(r.music, usual.music),
    effects: share(r.effects, usual.effects),
    quality: (['auto', 'low', 'medium', 'high'] as const).find((q) => q === r.quality) ?? usual.quality,
    language: typeof r.language === 'string' && /^[a-z-]{0,8}$/i.test(r.language) ? r.language : usual.language,
    calm: typeof r.calm === 'boolean' ? r.calm : usual.calm,
    textSize: typeof r.textSize === 'number' && r.textSize >= 0.8 && r.textSize <= 1.6 ? r.textSize : usual.textSize,
  };
}

export function createSettings(game: string) {
  const key = `${game}/settings`;
  const wantsCalm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    /* the usual ones */
  }
  const values = clean(raw, { ...USUAL, calm: wantsCalm });
  const heard = new Set<(s: Settings) => void>();
  return {
    values,
    set<K extends keyof Settings>(name: K, value: Settings[K]): void {
      Object.assign(values, clean({ ...values, [name]: value }, values));
      try {
        localStorage.setItem(key, JSON.stringify(values));
      } catch {
        /* they last until the page is closed */
      }
      for (const f of heard) f(values);
    },
    /** Called now and after every change. */
    watch(f: (s: Settings) => void): void {
      heard.add(f);
      f(values);
    },
  };
}
export type SettingsPart = ReturnType<typeof createSettings>;
