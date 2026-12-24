/** Every word on the screen, by key, one table a language (src/text/<language>.json). "{name}" in a text is filled in. */
export type Table = Record<string, string>;

export function createText(tables: Record<string, Table>, wanted = '', first = 'en') {
  const have = (l: string) => Object.hasOwn(tables, l);
  const pick = (l: string) => [l, l.split('-')[0] ?? ''].find(have) ?? first;
  let language = pick(wanted);
  return {
    languages: Object.keys(tables),
    get language() {
      return language;
    },
    use(l: string) {
      language = pick(l);
    },
    /** The text in the player's language, else in the first one, else the key itself: a missing word is seen, never a crash. */
    t(key: string, values: Record<string, string | number> = {}): string {
      const text = tables[language]?.[key] ?? tables[first]?.[key] ?? key;
      return text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
    },
  };
}
export type TextPart = ReturnType<typeof createText>;
