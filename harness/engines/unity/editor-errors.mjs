/**
 * harness/engines/unity/editor-errors.mjs: the engine editor's errors as the harness prints them (pure; re-exported by
 * harness/engines/unity/editor-service.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { slash as fwd } from '../../helpers.mjs';
import { firstErrors } from './run.mjs';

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

/** The C# errors in the log of an editor that is gone and cannot answer: { errors, said }. */
export function logErrors(logFile, project) {
  let log = '';
  try { log = fs.readFileSync(logFile, 'utf8'); } catch { return { errors: [], said: '' }; }
  const errors = normalizeErrors(firstErrors(log, 200).map((l) => {
    const [, file, line, code, message] = l.match(/^(.*)\((\d+),\d+\): error (CS\d+): ?(.*)$/) || [];
    return { file, line, code, message };
  }), project);
  return { errors, said: errors.length ? `: ${errors.length} compile error(s), the first ${formatError(errors[0])}` : '' };
}
