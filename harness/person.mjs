/**
 * harness/person.mjs — is a person deciding this? The console and the takes ask it before anything only a person may decide.
 *   personRefusal(by, env) -> '' or why not: no name, an agent's name, or a shell that belongs to a launched session.
 */
import { launchedSession, agentLikeName } from './agent-env.mjs';
import { isAgent } from './ask.mjs';

export function personRefusal(by, env = process.env) {
  const name = String(by || '').trim();
  if (!name) return 'a person decides this: --by <your name>';
  const session = launchedSession(env);
  if (session) return `a person decides this, and ${session}`;
  return isAgent(name) || agentLikeName(name) ? `a person decides this, and "${name}" is an agent's name` : '';
}
