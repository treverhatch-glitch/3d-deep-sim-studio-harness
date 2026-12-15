/**
 * harness/stats/note.mjs: append-only annotations on a train, task or agent. The tag comes from a fixed list, the
 * text is at most 300 characters (longer is refused, not cut), and token-looking strings are replaced before storing.
 */

export const NOTE_TAGS = ['external_infra', 'owner_override', 'root_cause', 'workaround', 'false_positive'];
export const NOTE_MAX = 300;

/** Replaces key=value secrets, bearer values and well-known token prefixes. */
export function scrubSecrets(text) {
  return String(text ?? '')
    .replace(/\b(key|token|secret|password|api[_-]?key)\s*[=:]\s*["']?[A-Za-z0-9+/_=-]{20,}["']?/gi, '$1=[removed]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [removed]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[removed]')
    .replace(/\bghp_[A-Za-z0-9]{8,}/g, '[removed]')
    .replace(/\bAIza[A-Za-z0-9_-]{8,}/g, '[removed]');
}

/** Stores one note. Returns { ok: true, text } or { ok: false, message } (one line). */
export function addNote(store, { targetKind, targetId, tag, text, by, now = Date.now() } = {}) {
  if (!NOTE_TAGS.includes(tag)) return { ok: false, message: `unknown tag "${tag}": use one of ${NOTE_TAGS.join(', ')}` };
  const raw = String(text ?? '');
  if (!raw.trim()) return { ok: false, message: 'the note text is empty' };
  if (raw.length > NOTE_MAX) return { ok: false, message: `the note text is ${raw.length} characters: the limit is ${NOTE_MAX}` };
  if (!targetKind || !targetId) return { ok: false, message: 'a note needs a target: --on <kind>:<id>' };
  const clean = scrubSecrets(raw);
  store.put('annotations', {
    ts: new Date(now).toISOString(),
    target_kind: String(targetKind),
    target_id: String(targetId),
    tag,
    text: clean,
    by: String(by || 'unknown'),
  });
  return { ok: true, text: clean };
}
