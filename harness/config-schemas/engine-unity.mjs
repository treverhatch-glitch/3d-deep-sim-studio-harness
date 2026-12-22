/**
 * harness/config-schemas/engine-unity.mjs — the names of the settings the harness reads under studio/game.json
 * engines.unity, so that a typo there is an error (harness/game-config-check.mjs) instead of a silent default.
 * A setting whose values another fragment checks (cache, trim, accelerator, mcp, landRecords, playtest.aiPlaytest,
 * twoPhase, rules.timedOutTtlMin) is that fragment's: it is known through its keys and not listed here again.
 * A new setting is one word added to READ below. A key that starts with `_` is a comment.
 */
const READ = `
  afterLand agentLandMin allowEmpty announce autoOffMaxHours batchAlone batchGroup batchMax batchMin batchPriority
  batchShape batchSkipFirst batchWaitMin bisect blame board boardMaxMin boardRounds builds byNameMin cacheDir cancelGapMin children
  codeOnly codeOnlyTimeoutMin compileFirst compileReuse compileSearch compileTimeoutMin cwd dropQueued editModeArgs exits
  flakyRetries flakyTests folder fullLand fullLandHours fullLandMaxHours fullLandWhen gate2 gateWorktree gates hang
  heavyKind infraRetry instantCulprit killedExits knownRedDays knownRedHours label land landAhead landBuild landMany landParts
  landProbe laneChecks leftOutHold logs loneOverlapHold media merge minFreeGb onLanded overseer overseerWindowMin
  ownTestsRed ownerPaths play playTiers preLand preLandTimeoutMin preQueue preVerify progress quarantine quarantineMax
  quarantineMaxDays quarantineTrustNames queueCompile queueCompileMaxMin queueRetestHours queueTests quickCheck
  quickCheckTimeoutMin ramTrace redRank reserve restartReuse results retryMaxFailures retryStages rig role rules service
  shots sparse stackDepth staleLaneHours starveHours switches tagMaxWaitHours tagsWhenIdle target targetRed timeoutMin
  timeoutPatterns timeoutRetry train trainAuto trainRetries trainRetryMin tune twins visual warm weakening window`;

export const ENGINE_UNITY_KEYS = Object.freeze(READ.split(/\s+/).filter((k) => k).sort());

/**
 * Names the harness does not read that the repo's own test fixtures write under engines.unity: a warning, not an error.
 * The value is where the setting lives, when there is one.
 */
export const ENGINE_UNITY_UNREAD = Object.freeze({ capture: '', focus: 'rules.focus', repo: '', shards: 'rules.shards' });

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export default {
  id: 'engine-unity',
  keys: ENGINE_UNITY_KEYS.map((k) => `engines.unity.${k}`),
  starterDefaults: {},
  validate(cfg) {
    const u = cfg?.engines?.unity;
    return u === undefined || isObj(u) ? [] : ['engines.unity is not an object'];
  },
};
