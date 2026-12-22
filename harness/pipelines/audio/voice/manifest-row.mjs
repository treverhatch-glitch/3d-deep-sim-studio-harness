/**
 * harness/pipelines/audio/voice/manifest-row.mjs — a made voice file in the asset ledger (studio/assets/manifest.json), so the
 * asset record and its stamps know it: its sha256, the provider and voice that made it, and the terms the script gives.
 */
import { emitEvent } from '../../../event.mjs';
import { entryFor, readManifest, writeManifest } from '../../../assets.mjs';

export function recordVoice(rel, line, by) {
  const m = readManifest();
  const old = m.assets.find((a) => a.file === rel);
  const top = m.assets.reduce((n, a) => Math.max(n, Number(String(a.id).slice(2)) || 0), 0);
  const { provider, voice, terms } = line.madeBy;
  const id = old?.id || `A-${String(top + 1).padStart(3, '0')}`;
  const row = entryFor(rel, { id, owner: 'this studio', by, kind: 'sound', pack: 'voice',
    origin: `voice line ${line.locale}/${line.lineId}`, madeBy: 'node harness/voice-pipeline.mjs make',
    generated: { tool: provider, model: voice, prompt: `${line.locale}/${line.lineId}`, terms } });
  row.statement = `Spoken by ${provider} (${voice}) from the studio's own script; the script gives the voice's terms as: ${terms}.`;
  writeManifest({ ...m, assets: old ? m.assets.map((a) => (a.file === rel ? row : a)) : [...m.assets, row] });
  emitEvent({ type: 'asset.added', agent: by, msg: `${row.id} ${rel} spoken by ${provider}` });
  return row;
}
