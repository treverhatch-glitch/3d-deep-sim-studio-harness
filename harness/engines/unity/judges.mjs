/**
 * harness/engines/unity/judges.mjs — the files of a Unity game that decide what its checks say, and how its C# tests are
 * read. The program that plays the rules is in the game's own repository (tools/SimCli), so a lane may not touch it.
 */
import { stripCs } from '../../cs-strip.mjs';
import { testsIn } from './test-text.mjs';

/** A test that is left out, or one that ends without an answer. Read after comments and strings are taken out. */
const LEFT_OUT = new RegExp(
  [
    String.raw`\[[^\][]*\b(?:Ignore|Explicit|Platform|UnityPlatform)(?:Attribute)?\b`,
    String.raw`\b(?:Ignore|Explicit)Attribute\b`,
    String.raw`\bAssert\s*\.\s*(?:Ignore|Inconclusive|Pass)\s*\(`,
  ].join('|'),
  'g',
);
const BUILD_WIDE = /(^|\/)(?:Directory\.(?:Build|Packages)\.(?:props|targets|rsp)|nuget\.config|global\.json|[^/]+\.runsettings)$/i;

/** Does a change of this file change what the checks of a game are, or how they are built? `had`: the target has it already. */
function changes(file, had) {
  if (BUILD_WIDE.test(file)) return true;
  const tool = /(^|\/)tools\/(Sim|SimCli|SimTests|EditorTests)\/(.+)$/.exec(file);
  // A new test beside the ones that are there is welcome; everything else there decides what a check says.
  return Boolean(tool) && !/(^|\/)(bin|obj|TestResults)\//.test(tool[3]) && (had || !/Tests$/.test(tool[2]) || !tool[3].endsWith('.cs'));
}

export const judges = Object.freeze({
  /** A game made before one of them existed never had it, and is not asked for it. */
  files: [
    'golden.json',
    'tools/SimCli/Play.cs',
    'tools/SimCli/Program.cs',
    'tools/SimCli/SimCli.csproj',
    'tools/Sim/Sim.csproj',
    'tools/SimTests/SimTests.csproj',
  ],
  changes,
  sources: ':(top,glob)**/*.cs',
  isTest: (file) => /(^|\/)[^/]*Tests?[^/]*(\/|\.cs$)/i.test(file) && file.endsWith('.cs'),
  maybe: 'Ignore|Explicit|Inconclusive|Platform|Assert[[:space:]]*[.][[:space:]]*Pass',
  leftOut: (text) => (stripCs(text).match(LEFT_OUT) || []).length,
  testsIn,
  seen: () => '',
});
