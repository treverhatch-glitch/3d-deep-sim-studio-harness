/**
 * harness/engine-table.mjs — the engines a game can be built in: what each costs, the commands of its gate, parity, capture
 * and export ({folder}, {game}, {seeds}, {frames}, {bin} are filled in by harness/engine.mjs), its program and its template.
 */
// Rig-time estimates (Godot is quick; Unreal is slow).
export const ENGINES = {
  unity: {
    label: 'Unity',
    state: 'what this harness is built for',
    cost: 'about 1.5 to 2 times Godot',
    why: 'C# is easy for agents and batch-mode tests work. 2.46.0: the sim is a pure C# assembly that .NET tests and '
      + 'compares with the web game without the editor or a licence (npm run engine:sim, npm run parity), so most '
      + 'changes never wait for Unity.',
    watch: 'Scenes and prefabs are YAML with GUIDs that agents break easily (the template builds its scene in code); the '
      + 'editor gate needs an install and an active licence on each machine that runs it; check the licence and seat '
      + 'terms.',
    // The editor's run: purity, version pin, Edit Mode and Play Mode tests with their NUnit results read (harness/unity.mjs).
    gate: 'node harness/unity.mjs gate {folder}',
    // Parity needs no editor: the same sim source, built with .NET (engine/_unity/tools/SimCli).
    parity: 'dotnet run --project {folder}/tools/SimCli -- parity {seeds}',
    capture: 'node harness/unity-capture.mjs --folder {folder} --out {folder}/captures',
    // A Unity track builds a Windows .exe by default, with no browser export (the web version is the
    // browser game). npm run engine -- link unity <repo> --build web turns the WebGL export back on.
    webExport: null,
    buildTarget: 'windows',
    bin: 'unity',
    env: 'STUDIO_UNITY',
    template: 'engine/_unity', scaffold: 'scripts/scaffold-unity-systems.mjs',
  },
  godot: {
    label: 'Godot 4',
    cost: 'lowest (the baseline)',
    state: 'frozen: it keeps working and gets no new features',
    why: 'Text scenes and GDScript that agents can read and diff, a free headless command line for tests and smoke runs, '
      + 'small installs. Agents can do everything without the editor; SendIt went from nothing to a playable game in '
      + 'about 3 hours. Best for stylised and mid-fidelity 3D.',
    watch: 'Fewer ready-made high-end effects than Unreal.',
    gate: '{bin} --headless --path {folder} --script res://tools/gate.gd',
    parity: '{bin} --headless --path {folder} --script res://tools/parity.gd -- {seeds}',
    // Real frames need a display: xvfb-run is added on a Linux server without one.
    capture: '{bin} --path {folder} --rendering-driver opengl3 --write-movie {folder}/captures/frame.png --fixed-fps 30 '
      + '--quit-after {frames}',
    webExport: '{folder}/export/web',
    bin: 'godot',
    env: 'STUDIO_GODOT',
    template: 'engine/_godot',
  },
  unreal: {
    label: 'Unreal 5',
    state: 'not supported: no template and no check',
    cost: 'about 3 to 5 times Godot',
    why: 'The best visuals.',
    watch: 'Blueprints and .uasset files are binary (agents can\'t read or diff them), C++ builds take minutes, installs '
      + 'and projects are huge. SendIt\'s Unreal attempt made slow progress for about 7 hours. Pick it only when the '
      + 'visuals are the product.',
    gate: '{bin} {folder}/{game}.uproject -ExecCmds="Automation RunTests Project" -unattended -nullrhi '
      + '-testexit="Automation Test Queue Empty"',
    parity: '{bin} {folder}/{game}.uproject -run=Parity -seeds={seeds} -unattended -nullrhi',
    capture: null,
    webExport: null,
    bin: 'UnrealEditor-Cmd',
    env: 'STUDIO_UNREAL',
    template: null,
  },
};
