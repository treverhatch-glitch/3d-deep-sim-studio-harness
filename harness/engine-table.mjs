/**
 * harness/engine-table.mjs — the engines a game can be built in: what each costs, the commands of its gate, parity, capture
 * and export ({folder}, {game}, {seeds}, {frames}, {bin} are filled in by harness/engine.mjs), its program and its template.
 */
export const ENGINES = {
  unity: {
    label: 'Unity',
    state: 'what this harness is built for',
    cost: 'an editor run on the first import, then seconds with .NET',
    why: 'C# is easy for agents and batch-mode tests work. 2.46.0: the sim is a pure C# assembly that .NET tests and '
      + 'compares with the web game without the editor or a licence (npm run engine:sim, npm run parity), so most '
      + 'changes never wait for Unity.',
    watch: 'Scenes and prefabs are YAML with GUIDs that agents break easily (the template builds its scene in code); the '
      + 'editor gate needs an install and an active licence on each machine that runs it; check the licence and seat '
      + 'terms.',
    // The editor's run: purity, version pin, Edit Mode and Play Mode tests with their NUnit results read (harness/engines/unity/unity.mjs).
    gate: 'node harness/engines/unity/unity.mjs gate {folder}',
    // Parity needs no editor: the same sim source, built with .NET (engine/_unity/tools/SimCli).
    parity: 'dotnet run --project {folder}/tools/SimCli -- parity {seeds}',
    capture: 'node harness/engines/unity/capture.mjs --folder {folder} --out {folder}/captures',
    // A Unity track builds a Windows .exe by default, with no browser export (the web version is the
    // browser game). npm run engine -- link unity <repo> --build web turns the WebGL export back on.
    webExport: null,
    buildTarget: 'windows',
    bin: 'unity',
    env: 'STUDIO_UNITY',
    template: 'engine/_unity', scaffold: 'scripts/scaffold-unity-systems.mjs',
  },
};
