/** harness/engines/unity/project.mjs — a Unity project's files, for harness/engines/project.mjs. */
import { projectFiles } from './checks/docs.mjs';
import { csharpSyntax } from './checks/csharp-syntax.mjs';
import { shippedFiles, shippedPackages, strippingRules } from './checks/release.mjs';
import { writeMissingMetas } from './meta.mjs';
import { analyzeAsmGraph, asmdefsAt, asmGraph, owningAsmdefOf, resolveAsmRef, scanAsmdefs } from './modularity.mjs';
import * as quarantine from './quarantine-filter.mjs';
import { lintUnityFiles } from './yaml-lint.mjs';

export const project = Object.freeze({
  files: projectFiles,
  modules: { scan: scanAsmdefs, at: asmdefsAt, ownerOf: owningAsmdefOf, resolve: resolveAsmRef, graph: analyzeAsmGraph, graphOf: asmGraph },
  writeIds: writeMissingMetas,
  syntax: csharpSyntax,
  lint: lintUnityFiles,
  shipped: { files: shippedFiles, packages: shippedPackages, stripping: strippingRules },
  quarantine: {
    filter: quarantine.unityQuarantineFilter,
    unsafe: quarantine.unsafeQuarantineNames,
    positive: quarantine.unityPositiveFilterArg,
    editMode: quarantine.editModeQuarantineArgs,
    env: (names) => quarantine.quarantineFilterEnv('unity', names),
  },
});
