/** harness/engines/unity/args.mjs — the arguments of a batch-mode Unity run. -noUpm is refused: without the package manager the project's packages are not there and tests vanish. */
/**
 * Refuse -noUpm.
 * Throws an Error with code `EFORBIDDEN_UNITY_FLAG` if `-noUpm` is present.
 */
export function assertSafeUnityArgs(args = []) {
  for (const a of args || []) {
    const s = String(a || '')
      .trim()
      .toLowerCase();
    if (s === '-noupm' || s === '--noupm') {
      const err = new Error('INV-UT1.2 violation: -noUpm is strictly forbidden in Unity batchmode flags');
      err.code = 'EFORBIDDEN_UNITY_FLAG';
      throw err;
    }
  }
  return args;
}

/**
 * The arguments of a test run.
 */
export function buildUnityBatchArgs({
  projectPath,
  platform = 'PlayMode',
  resultsFile = null,
  logFile = '-',
  graphics = false,
  category = null,
  extraArgs = [],
} = {}) {
  assertSafeUnityArgs(extraArgs);
  const args = [
    '-batchmode',
    ...(graphics ? [] : ['-nographics']),
    '-projectPath',
    projectPath,
    '-runTests',
    '-testPlatform',
    platform,
    ...(category ? ['-testCategory', category] : []),
    ...(resultsFile ? ['-testResults', resultsFile] : []),
    '-logFile',
    logFile,
    ...(extraArgs || []),
  ];
  return assertSafeUnityArgs(args);
}
