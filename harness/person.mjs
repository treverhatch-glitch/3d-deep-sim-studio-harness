/**
 * harness/person.mjs — is a person deciding this? The console and the takes ask it before anything only a person may decide.
 *   personRefusal(by, env) -> '' or why not: no name, an agent's name, or a shell that belongs to a launched session.
 */
import { launchedSession, agentLikeName } from './agent-env.mjs';

export function personRefusal(by, env = process.env) {
  const name = String(by || '').trim();
  if (!name) return 'a person decides this: --by <your name>';
  const session = launchedSession(env);
  if (session) return `a person decides this, and ${session}`;
  return agentLikeName(name) ? `a person decides this, and "${name}" is an agent's name` : '';
}

/**
 * Who may speak for the person who owns the game: a person's name. From inside an agent it is a relay, so it needs their own
 * words and where they said them.
 */
export function devSays(by, { quote = '', source = '' } = {}) {
  if (!by || agentLikeName(by))
    return { ok: false, message: `${by || 'Nobody'} looks like an agent. Only a person says yes here (--by <your name>).` };
  const inAgent = Boolean(process.env.STUDIO_ROLE || process.env.STUDIO_LOCK_OWNER);
  if (inAgent && (String(quote).trim().length < 4 || !String(source).trim()))
    return { ok: false, message: `Relayed from an agent: give ${by}'s own words and where they said them (--quote "…" --source "…").` };
  return { ok: true, relayedBy: inAgent ? process.env.STUDIO_LOCK_OWNER || 'an agent' : null };
}
