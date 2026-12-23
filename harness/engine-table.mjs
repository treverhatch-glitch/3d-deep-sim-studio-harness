/**
 * harness/engine-table.mjs — the engines a game can be built in: what each costs, the commands of its gate, capture and
 * export ({folder}, {game}, {frames}, {bin} are filled in by harness/engine.mjs), its program and its template.
 */
export const ENGINES = {
  unity: {
    label: 'Unity',
    state: 'what this harness is built for',
    cost: 'an editor run on the first import, then seconds with .NET',
    why: 'C# is easy for agents and batch-mode tests work. The sim is a pure C# assembly that .NET tests without '
      + 'the editor or a licence (npm run engine -- sim), so most changes never wait for Unity.',
    watch: 'Scenes and prefabs are YAML with GUIDs that agents break easily (the template builds its scene in code); the '
      + 'editor gate needs an install and an active licence on each machine that runs it; check the licence and seat '
      + 'terms.',
    // The editor's run: purity, version pin, Edit Mode and Play Mode tests with their NUnit results read (harness/engines/unity/unity.mjs).
    gate: 'node harness/engines/unity/unity.mjs gate {folder}',
    capture: 'node harness/engines/unity/capture.mjs --folder {folder} --out {folder}/captures',
    // A Windows .exe by default. npm run engine -- link unity <repo> --build web makes a WebGL export instead.
    webExport: null,
    buildTarget: 'windows',
    bin: 'unity',
    env: 'STUDIO_UNITY',
    template: 'engine/_unity', scaffold: 'scripts/scaffold-unity-systems.mjs',
  },
};
