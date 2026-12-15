/**
 * harness/oom-signature.mjs: tells a memory-kill from a finished job's result (pure, no file or process access).
 * heavy-budget.mjs re-exports oomSignature.
 */
/**
 * A memory-kill signature in a finished job ({ status, signal, stdout, stderr }): a short text, or ''. Windows
 * STATUS_NO_MEMORY (0xC0000017: 3221225495 / -1073741801), Node "JavaScript heap out of memory", exit 137 on POSIX
 * (SIGKILL, the OOM killer).
 */
export function oomSignature(res, { platform = process.platform } = {}) {
  if (!res) return '';
  const code = res.status ?? res.code;
  if (code === 3221225495 || code === -1073741801) return `exit ${code} (0xC0000017, out of memory)`;
  const text = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (/JavaScript heap out of memory/i.test(text)) return 'JavaScript heap out of memory';
  if (/0xC0000017/i.test(text)) return '0xC0000017 (out of memory)';
  if (platform !== 'win32' && code === 137) return 'exit 137 (killed: out of memory)';
  return '';
}
