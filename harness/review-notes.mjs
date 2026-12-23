/**
 * harness/review-notes.mjs — which review notes (studio/reviews/*.md) count as an approval of a task. A note counts when its last
 * "Verdict:" line approves, its reviewer saw the whole change, and it is not the builder's own: another model family, or the
 * same family in a session of its own (header "same-family: own session") while studio/review.json does not say "sameFamily": "off".
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, readRecentEvents } from './event.mjs';
import { modelFamily } from './families.mjs';
import { readJson } from './fsafe.mjs';
import { mainRoot } from './main-root.mjs';
import { coverageOf, toReview } from './review-parts.mjs';
import { taggedCommits } from './task-changes.mjs';

export const REVIEWS = 'studio/reviews';
export const reviewSettings = (root = mainRoot()) => ({ sameFamily: 'on', ...readJson(path.join(root, 'studio', 'review.json'), {}) });
export const SAME_FAMILY = 'same-family: own session';
const NO = /\b(request(?:ed)? changes|changes requested|changes|reject(?:ed)?|blocking)\b/i;

/** What a note says: { approves, reviewer, implementer, sameFamily, seen }. */
export function readNote(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const verdict = [...t.matchAll(/^[ \t>*_#-]*verdict[ \t*_]*:[ \t*_]*(.*)$/gim)].at(-1)?.[1] || '';
  return {
    approves: /\b(approve[sd]?|lgtm)\b/i.test(verdict) && !NO.test(verdict),
    reviewer: /^model-family\s*:\s*(\S+)/im.exec(t)?.[1] || '',
    implementer: /^implementer-family\s*:\s*(\S+)/im.exec(t)?.[1] || '',
    sameFamily: /^same-family\s*:/im.test(t),
    seen: coverageOf(t),
  };
}
/** '' or why a note is no second opinion. */
export function noteRefusal(n, { implementer = '', changed = 0, settings = reviewSettings() } = {}) {
  const [by, built] = [modelFamily(n.reviewer), modelFamily(implementer || n.implementer)];
  if (by === 'unknown' || built === 'unknown')
    return 'it does not say which model family reviewed it and which built it (model-family:, implementer-family:)';
  if (by === built && settings.sameFamily === 'off')
    return `it is from the builder's own family (${by}), and studio/review.json has sameFamily off`;
  if (by === built && !n.sameFamily) return `it is from the builder's own family (${by}) and does not say "${SAME_FAMILY}"`;
  const total = Math.max(changed, n.seen?.files || 0);
  if (n.seen && n.seen.seen < total) return `the reviewer saw ${n.seen.seen} of ${total} files: split the task, or review the rest`;
  return n.seen && n.seen.kbSent < n.seen.kb ? `the reviewer saw ${n.seen.kbSent} of ${n.seen.kb} KB` : '';
}
/** { ok, why } for a task: is there an approval that counts, written since? */
export function approvals(id, since = 0) {
  const dir = path.join(REPO_ROOT, REVIEWS);
  const notes = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((f) => f.endsWith('.md') && fs.statSync(path.join(dir, f)).mtimeMs >= since)
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .filter((t) => new RegExp(`\\b${id}\\b`).test(t))
    .map(readNote);
  const implementer = readRecentEvents(20000).findLast((e) => e.type === 'task.start' && e.task === id)?.model || '';
  const changed = toReview([...new Set(taggedCommits(id).flatMap((c) => c.files))]).length;
  const why = notes.filter((n) => n.approves).map((n) => noteRefusal(n, { implementer, changed }));
  if (why.includes('')) return { ok: true, why: '' };
  return {
    ok: false,
    why: why[0] ? `an approval is there, but ${why[0]}` : `no approving review of ${id} since it started: npm run review -- ${id}`,
  };
}
