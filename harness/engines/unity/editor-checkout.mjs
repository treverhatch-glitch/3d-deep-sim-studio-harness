/**
 * harness/engines/unity/editor-checkout.mjs — before the editor service checks out another commit under its check editor. A well editor
 * stays open: the compile request that follows refreshes it on the new files, which is what a warm editor is for. One that
 * does not answer, is at work, or is not surely ours is ended first: files must not change under an editor nobody can ask.
 */
import path from 'node:path';
import { editorAlive, healthy, readInstance, stopEditor } from './editor-client.mjs';

/** Throws when an editor that has to end cannot be ended: then the checkout stays as it is. */
export async function readyForCheckout(engine, { root, dir, env, log }) {
  const cur = readInstance(root, engine, 'check');
  if (!cur?.pid || !editorAlive(cur) || path.resolve(cur.project || '') !== path.resolve(dir)) return;
  const h = healthy(engine, { root, instance: 'check', env });
  if (h.ok && !h.hb?.busy) return;
  const st = await stopEditor(engine, { root, instance: 'check', env, log, why: 'checkout before check' });
  if (!st.ok) throw new Error(st.why || 'could not stop the running check editor before checkout');
}
