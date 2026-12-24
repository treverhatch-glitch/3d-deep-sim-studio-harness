/**
 * Saved games. Each slot keeps the last good save beside the new one, with a checksum, so a crash, a full disk or a half-written save
 * never takes a game away. A save says which version wrote it; `migrate[n]` turns a version n save into version n + 1.
 */
export interface Store {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}
export interface SaveOptions {
  game: string;
  version: number;
  migrate?: Record<number, (state: any) => unknown>;
  store?: Store;
}
export interface Saved<State> {
  state: State;
  at: number;
  /** 'backup': the newest save was damaged and the one before it was read. */
  from: 'main' | 'backup';
}

/** A short checksum that finds damage. It is no protection against a player who edits a save. */
export function checksum(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** For a page that may not keep anything: saves last until it is closed, and `lasting` tells the game to say so. */
export function memoryStore(): Store {
  const all = new Map<string, string>();
  return { get: (k) => all.get(k) ?? null, set: (k, v) => void all.set(k, v), remove: (k) => void all.delete(k) };
}

function browserStore(): Store | null {
  try {
    const s = globalThis.localStorage;
    s.setItem('studio-probe', '1');
    s.removeItem('studio-probe');
    return { get: (k) => s.getItem(k), set: (k, v) => s.setItem(k, v), remove: (k) => s.removeItem(k) };
  } catch {
    return null;
  }
}

export function createSaves<State>({ game, version, migrate = {}, store }: SaveOptions) {
  const kept = store ?? browserStore();
  const db = kept ?? memoryStore();
  const key = (slot: string) => `${game}/save/${slot}`;

  const pack = (state: State, at: number) => {
    const body = JSON.stringify({ v: version, at, state });
    return `${checksum(body)}\n${body}`;
  };
  const unpack = (text: string | null): { state: State; at: number } | null => {
    try {
      const cut = text?.indexOf('\n') ?? -1;
      if (!text || cut < 0 || checksum(text.slice(cut + 1)) !== text.slice(0, cut)) return null;
      const file = JSON.parse(text.slice(cut + 1)) as { v: number; at: number; state: unknown };
      if (file.v > version) return null; // a newer game wrote it
      for (let v = file.v; v < version; v += 1) {
        const step = migrate[v];
        if (!step) return null;
        file.state = step(file.state);
      }
      return { state: file.state as State, at: file.at };
    } catch {
      return null;
    }
  };

  return {
    /** false: this page keeps nothing after it is closed (a private window, a blocked frame). */
    lasting: Boolean(kept),
    /** true when the save was written and reads back. */
    write(slot: string, state: State, at = Date.now()): boolean {
      try {
        const old = db.get(key(slot));
        if (old && unpack(old)) db.set(`${key(slot)}.bak`, old);
        const text = pack(state, at);
        db.set(key(slot), text);
        return db.get(key(slot)) === text;
      } catch {
        return false;
      }
    },
    read(slot: string): Saved<State> | null {
      const main = unpack(db.get(key(slot)));
      if (main) return { ...main, from: 'main' };
      const back = unpack(db.get(`${key(slot)}.bak`));
      return back ? { ...back, from: 'backup' } : null;
    },
    remove(slot: string): void {
      db.remove(key(slot));
      db.remove(`${key(slot)}.bak`);
    },
    /** A save as text a player can copy to another device. */
    toCode: (state: State): string => btoa(Array.from(new TextEncoder().encode(pack(state, Date.now())), (b) => String.fromCharCode(b)).join('')),
    fromCode(code: string): State | null {
      try {
        return unpack(new TextDecoder().decode(Uint8Array.from(atob(code.trim()), (c) => c.charCodeAt(0))))?.state ?? null;
      } catch {
        return null;
      }
    },
  };
}
export type Saves<State> = ReturnType<typeof createSaves<State>>;
