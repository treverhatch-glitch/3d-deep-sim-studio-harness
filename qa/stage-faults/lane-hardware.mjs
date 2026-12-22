/**
 * qa/stage-faults/lane-hardware.mjs — one planted fault for each stage that refuses a start (admissionDecision). The
 * machine's figures (free RAM, free disk) are stand-ins.
 */
import fs from 'node:fs';
import path from 'node:path';
import { admissionDecision } from '../../harness/pipelines/lane-hardware/core.mjs';

const GB = 1024 ** 3;
const disk = (freeGb) => () => ({ bavail: (freeGb * GB) / 4096, blocks: (500 * GB) / 4096, bsize: 4096 });

export function faults({ tmp }) {
  let n = 0;
  /** A studio with a disk floor of 10 GB, room for four builders and two engine gates; `files` go beside game.json. */
  const studio = (files = {}) => {
    const root = path.join(tmp, `s${n += 1}`);
    const game = { disk: { hardFloorGb: 10, minFreeGb: 10 }, hardware: { maxConcurrentSubagents: 4, maxParallelUnityGates: 2 } };
    for (const [rel, body] of Object.entries({ 'studio/game.json': game, ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), JSON.stringify(body));
    }
    return root;
  };
  /** One question of `kind`: the rows of its stages. */
  const ask = (kind, { ramGb = 64, diskGb = 100, files, ...facts } = {}) => () => {
    const mem = JSON.stringify({ freeGb: ramGb, commitUsedGb: 10, commitLimitGb: 128 });
    // A land stage refusal signals an event; it goes to a file under tmp.
    const was = process.env.AGENT_EVENTS_FILE;
    process.env.AGENT_EVENTS_FILE = path.join(tmp, 'events.jsonl');
    try {
      return admissionDecision({ kind, root: studio(files), env: { STUDIO_TEST_LIVE_MEM: mem },
        statfs: disk(diskGb), silent: true, key: 'probe', role: 'builder', activeBuilders: 0, ...facts }).stages;
    } finally {
      if (was === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = was;
    }
  };
  const landing = { '.studio/locks/unity-train.lock':
    { engine: 'unity', id: 'TR1', pid: process.pid, at: Date.now(), ramGb: 27.8, stage: 'land', full: { why: 'a full run' } } };
  const claim = { kind: 'heavy', ramGb: 4, cpuThreads: 1 };
  const state = { known: true, freeRamGb: 20, usableRamGb: 28, cpuCap: 12, cpuUsed: 0, cores: 8 };
  const heavy = (holders) => ask('heavy', { claim, state, room: { slots: 1, holders } });

  const oneGate = { 'studio/game.json': { hardware: { maxParallelUnityGates: 1 } } };

  return [
    { stage: 'profile', what: 'a second engine gate on a machine set to one', says: /one engine gate|ONE_GATE|maxParallel/i,
      bad: ask('second-gate', { files: oneGate }), good: ask('second-gate') },
    { stage: 'disk', what: 'a disk under the hard floor', says: /disk_below_hard_floor/,
      bad: ask('session', { diskGb: 2 }), good: ask('session') },
    { stage: 'ram', what: 'a session with too little free RAM', says: /low_ram/,
      bad: ask('session', { ramGb: 1 }), good: ask('session') },
    { stage: 'stage-reserve', what: 'a new builder that would eat into a running land stage', says: /beside the/,
      bad: ask('session', { files: landing, ramGb: 10 }), good: ask('session', { files: landing }) },
    { stage: 'agents', what: 'one builder more than the machine holds', says: /agent_cap/,
      bad: ask('session', { activeBuilders: 4 }), good: ask('session', { activeBuilders: 3 }) },
    { stage: 'second-gate', what: 'a second gate under its free RAM floor', says: /RAM_BELOW_SECOND_GATE_FLOOR/,
      bad: ask('second-gate', { ramGb: 4.4 }), good: ask('second-gate') },
    { stage: 'budget', what: 'a heavy job while the only slot is taken', says: /slot/,
      bad: heavy([{ claim }]), good: heavy([]) },
  ];
}
