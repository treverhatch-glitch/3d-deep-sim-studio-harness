/** harness/engines/unity/project.mjs — a Unity project's files, for harness/engines/project.mjs. */
import { infraAbort } from '../../engine-proof.mjs';
import { mainRoot } from '../../main-root.mjs';
import { projectFiles } from './checks/docs.mjs';
import { csharpSyntax } from './checks/csharp-syntax.mjs';
import { shippedFiles, shippedPackages, strippingRules } from './checks/release.mjs';
import { cacheLine, seedLibrary } from './cache.mjs';
import { kits, makeProject } from './kit.mjs';
import { writeMissingMetas } from './meta.mjs';
import { analyzeAsmGraph, asmdefsAt, asmGraph, owningAsmdefOf, resolveAsmRef, scanAsmdefs } from './modularity.mjs';
import { quarantineFilterEnv, unityQuarantineFilter } from './quarantine-filter.mjs';
import { lintUnityFiles } from './yaml-lint.mjs';

export const project = Object.freeze({
  files: projectFiles,
  modules: { scan: scanAsmdefs, at: asmdefsAt, ownerOf: owningAsmdefOf, resolve: resolveAsmRef, graph: analyzeAsmGraph, graphOf: asmGraph },
  writeIds: writeMissingMetas,
  syntax: csharpSyntax,
  notTheWork: (text) => infraAbort({ log: text, engine: 'unity' })?.text || '',
  laneReady: ({ dir }) => cacheLine(seedLibrary(dir, { mainRoot: mainRoot() })),
  lint: lintUnityFiles,
  shipped: { files: shippedFiles, packages: shippedPackages, stripping: strippingRules },
  kits: { list: kits, make: makeProject },
  quarantine: { filter: unityQuarantineFilter, env: quarantineFilterEnv },
});
