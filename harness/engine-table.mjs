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
    run: 'harness/engines/unity/unity.mjs',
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
  threejs: {
    label: 'Three.js',
    state: 'for games in a browser: one link to play, on a computer and a phone',
    cost: 'nothing to install but Node and a browser; every check of a small game takes a minute or two',
    why: 'TypeScript all the way: the rules play whole games in milliseconds, and the built game is opened in a real browser by the land.',
    watch: 'No consoles, one thread for most of the work, and a phone waits for every megabyte. A shop (Steam) needs a wrapper this '
      + 'harness does not make yet.',
    run: 'harness/engines/threejs/run.mjs',
    gate: 'node harness/engines/threejs/run.mjs gate {folder}',
    capture: 'node harness/engines/threejs/run.mjs capture {folder} --out {folder}/captures',
    webExport: '{folder}/dist',
    buildTarget: 'web',
    bin: 'node',
    env: 'STUDIO_BROWSER',
    template: 'engine/_threejs', scaffold: 'scripts/new-threejs-game.mjs',
  },
};
