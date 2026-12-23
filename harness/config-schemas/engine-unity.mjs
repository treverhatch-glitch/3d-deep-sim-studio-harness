/**
 * harness/config-schemas/engine-unity.mjs — the settings the harness reads under studio/game.json engines.unity, so that a typing
 * error there is found (harness/game-config-check.mjs) and not silently ignored. Settings that another file of this folder checks
 * (accelerator, mcp) are that file's.
 */
export const ENGINE_UNITY_KEYS = Object.freeze(
  `allowEmpty batchMax builds codeOnly codeOnlyTimeoutMin cwd folder gateWorktree infraRetry label land landBuild landMany landWarm
   laneGb ownerPaths quarantine quarantineMax quarantineMaxDays role service target timeoutMin visual weakening`
    .split(/\s+/)
    .sort(),
);
/** Read by older versions of the harness and by nothing now: worth a word, never an error. */
export const ENGINE_UNITY_PAST = Object.freeze(
  `afterLand agentLandMin announce autoOffMaxHours batchAlone batchGroup batchMin batchPriority batchShape batchSkipFirst batchWaitMin bisect
   blame board boardMaxMin boardRounds byNameMin cache cacheDir cancelGapMin capture children compileFirst compileReuse compileSearch
   compileTimeoutMin dropQueued editModeArgs exits flakyRetries flakyTests focus fullLand fullLandHours fullLandMaxHours fullLandWhen gate2 gates
   hang heavyKind instantCulprit killedExits knownRedDays knownRedHours landAhead landParts landProbe landRecords laneChecks leftOutHold logs
   loneOverlapHold media merge minFreeGb onLanded overseer overseerWindowMin ownTestsRed play playTiers playtest preLand preLandTimeoutMin
   preQueue preVerify progress quarantineTrustNames queueCompile queueCompileMaxMin queueRetestHours queueTests quickCheck quickCheckTimeoutMin
   ramTrace redRank repo reserve restartReuse results retryMaxFailures retryStages rig rules shards shots sparse stackDepth staleLaneHours
   starveHours switches tagMaxWaitHours tagsWhenIdle targetRed timeoutPatterns timeoutRetry train trainAuto trainRetries trainRetryMin trim tune
   twins twoPhase warm window`.split(/\s+/),
);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export default {
  id: 'engine-unity',
  keys: ENGINE_UNITY_KEYS.map((k) => `engines.unity.${k}`),
  starterDefaults: {},
  validate(cfg) {
    const u = cfg?.engines?.unity;
    if (u !== undefined && !isObj(u)) return ['engines.unity is not an object'];
    return ['boolean', 'undefined'].includes(typeof u?.landWarm) ? [] : ['engines.unity.landWarm is true or false'];
  },
};
