/**
 * harness/rules-kept.mjs — 3.7.0 (c) H-23: a restarted train keeps the rules greens its unchanged lanes earned.
 * The cause found: rules.shards.freshEveryHours (the backstop of keep "reads") is written only by a sharded run that
 * passed and reused nothing from another tree. A running studio's full pass comes from its landings (rulesLanded), so
 * no such run happens, the mark ages past 24 h (or never exists), and from then every focus check refused every green
 * from another tree. A restart's batch is another tree (the held lane is out): every part ran again.
 * Now a focus check refuses only a green from another tree that is itself older than freshEveryHours while the backstop
 * is due: every reused green is at most that old, as before, and a fresh one answers. The sharded run stays the strict
 * backstop (when due it reuses nothing from another tree but what a restart has just proved: provedNow). Each kept part
 * says the train that earned it.
 */

/** Does a kept green answer for tree `tree`? Its own tree always; another tree unless the backstop is due and it is old. */
export function keptAnswers(hit, tree, freshDue, cfg, now = Date.now()) {
  if (!hit) return false;
  if (hit.tree === tree || !freshDue) return true;
  const h = Number(cfg?.shards?.freshEveryHours);
  const at = Date.parse(hit.at || '');
  return h > 0 && Number.isFinite(at) && now - at < h * 3600000;
}

const PROVED_H = 6;
/**
 * Did a restart prove this green for its smaller batch just now (train-restart.mjs carryGreens, within 6 h)? Then it answers
 * a sharded check whose backstop is due, while it is itself younger than freshEveryHours. The backstop stays due.
 */
export function provedNow(hit, cfg, now = Date.now()) {
  const since = now - Date.parse(hit?.carriedAt || '');
  const age = now - Date.parse(hit?.at || '');
  return Boolean(hit?.carried) && since >= 0 && since < PROVED_H * 3600000 && age < Number(cfg?.shards?.freshEveryHours) * 3600000;
}

/** The train a kept green came from: its rules run's id less a slice, whole-batch, boarding, ahead or full suffix. */
export const trainOf = (id) => String(id || '').replace(/-(s\d+|whole|board\d+|ahead|full)$/, '') || null;

/** "kept green from train <id>: N of M parts" (one clause per train, most first), or '' when nothing was kept. */
export function keptFromSay(hits = [], total = 0) {
  if (!hits.length) return '';
  const by = new Map();
  for (const h of hits) { const t = trainOf(h?.train) || 'an earlier check'; by.set(t, (by.get(t) || 0) + 1); }
  const list = [...by.entries()].sort((a, b) => b[1] - a[1]);
  return list.map(([t, n]) => `kept green from ${t === 'an earlier check' ? t : `train ${t}`}: ${n} of ${total} parts`).join('; ');
}

/** A focus check's line on what it kept and, while the backstop is due, what it does not take ('' when neither). */
export function keptLine(kept, total, freshDue, cfg) {
  const due = freshDue ? `rules.shards: the backstop is due (${freshDue}): a green from another tree older than`
    + ` ${cfg?.shards?.freshEveryHours} h does not answer` : '';
  return [keptFromSay(kept, total), due].filter(Boolean).join('; ');
}
