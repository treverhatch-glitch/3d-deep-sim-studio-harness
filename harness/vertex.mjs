/**
 * harness/vertex.mjs — the owner's Google Cloud account for making pictures: its key and project (VERTEX_API_KEY, VERTEX_PROJECT_ID)
 * are read from the main checkout's .env for each request, never put in an agent's environment and never printed.
 * STUDIO_VERTEX_BASE_URL (in that .env): another address, https, or http on this machine.
 */
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readEnvFile } from './dotenv.mjs';

export const VERTEX_KEY_ENV = 'VERTEX_API_KEY';
export const VERTEX_PROJECT_ENV = 'VERTEX_PROJECT_ID';

/** The main checkout (a lane copy's .studio is the main checkout's, so its parent is the main checkout). */
export const studioRoot = () => path.dirname(STUDIO_STATE_DIR);

export { readEnvFile };
export const mainEnv = (root = studioRoot()) => readEnvFile(path.join(root, '.env'));

/** The OpenAI-compatible base to forward to: { base, why } (base null with a reason when it can't be used). */
export function vertexUpstream(vals) {
  const set = String(vals.STUDIO_VERTEX_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (set) {
    let u;
    try {
      u = new URL(set);
    } catch {
      return { base: null, why: 'STUDIO_VERTEX_BASE_URL is not a URL' };
    }
    const loop = /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && loop)) return { base: set, why: '' };
    return { base: null, why: 'STUDIO_VERTEX_BASE_URL must be https (or http on 127.0.0.1): the key goes there' };
  }
  const project = String(vals[VERTEX_PROJECT_ENV] || '').trim();
  if (!project) return { base: null, why: `${VERTEX_PROJECT_ENV} is not set` };
  return {
    base: `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/global/endpoints/openapi`,
    why: '',
  };
}
