#!/usr/bin/env node
/**
 * qa/verify-unity-editor-rules.mjs — the template's editor decisions that use no engine type, run by .NET: what a texture's name
 * says (tools/EditorTests), what the importer keeps of a model, and when a test run is a pass. The files are the ones Unity
 * compiles, and the editor scripts must still ask them: a copy of the rule beside the call would not be tested.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { onPath } from '../harness/helpers.mjs';

const U = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine', '_unity');
const EDITOR = path.join(U, 'Assets', 'Editor');
const dotnet = process.env.STUDIO_DOTNET || 'dotnet';
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${String(seen).slice(-1500)}`);
};
const text = (f) => fs.readFileSync(path.join(EDITOR, f), 'utf8');

const importer = text('StudioAssetPostprocessor.cs');
ok('the importer asks the tested rules', /StudioTextureNames\.Read\(/.test(importer) && /StudioModelImport\.TakesPresets\(/.test(importer)
  && /StudioModelImport\.Kept\(/.test(importer));
ok('the rig, scale and mesh of a model are set in one place, behind that question', (importer.match(/imp\.animationType = /g) || []).length === 1
  && (importer.match(/imp\.globalScale = /g) || []).length === 1);
ok('the editor service asks the tested verdict', /StudioTestVerdict\.Why\(result\.PassCount/.test(text(path.join('StudioService', 'StudioEditorService.cs'))));
if (!onPath(dotnet)) console.log('SKIP no .NET SDK here: the C# rules were not run on this machine');
else {
  const r = spawnSync(dotnet, ['test', path.join(U, 'tools', 'EditorTests')], { encoding: 'utf8', windowsHide: true, timeout: 5 * 60000,
    env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_UI_LANGUAGE: 'en' } });
  const m = /Passed!\s+-\s+Failed:\s+0, Passed:\s+(\d+), Skipped:\s+0/.exec(r.stdout || '');
  ok('every rule holds: names, models and verdicts', r.status === 0 && Number(m?.[1]) >= 31, `${r.stdout}${r.stderr}${r.error || ''}`);
}
console.log(`EDITOR-RULES verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
