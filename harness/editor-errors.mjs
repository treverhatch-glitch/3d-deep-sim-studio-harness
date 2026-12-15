/**
 * harness/editor-errors.mjs: the engine editor's errors as the harness prints them (pure; re-exported by
 * harness/editor-service.mjs).
 */
import path from 'node:path';
import { slash as fwd } from './helpers.mjs';

/** Errors as the harness prints them: project-relative, forward slashes, a number for the line. */
export function normalizeErrors(list, project = null) {
  return (Array.isArray(list) ? list : []).filter((e) => e && typeof e === 'object').map((e) => {
    let file = String(e.file || '').replace(/\\/g, '/');
    if (project && file) {
      const abs = fwd(path.resolve(project));
      if (file.toLowerCase().startsWith(`${abs.toLowerCase()}/`)) file = file.slice(abs.length + 1);
    }
    return { file, line: Number(e.line) || 0, code: String(e.code || ''), message: String(e.message || '').trim() };
  });
}
export const formatError = (e) => `${e.file || '?'}(${e.line || 0}): ${e.code ? `${e.code} ` : ''}${e.message}`;
