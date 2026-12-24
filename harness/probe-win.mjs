import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { openBrowser, serve } from './engines/threejs/browser.mjs';
import { build } from './engines/threejs/play.mjs';
import { makeProject } from './engines/threejs/kit.mjs';
const dir=path.join(os.tmpdir(),'g1'); makeProject({root:process.cwd(),kit:process.argv[2],dir});
const T0=Date.now(); const T=()=>((Date.now()-T0)/1000).toFixed(1); const dist=path.join(os.tmpdir(),'d1');
console.log(T(),'build',JSON.stringify(build(dir,'studio',{out:dist}).problems));
for (const extra of ['', '--use-angle=swiftshader','--use-angle=warp']) for (const q of ['low','high']) {
  process.env.PROBE_FLAGS=extra; const t0=Date.now(); const t=()=>((Date.now()-t0)/1000).toFixed(1);
  try { const s=await serve(dist); const b=await openBrowser(); const p=await b.page({width:960,height:540,own:s.url,before:`Storage.prototype.getItem=function(n){return n.endsWith('/settings')?'{"quality":"${q}"}':null}`}); await p.open(s.url);
  await p.until('window.studio?.ready && document.querySelector("[data-choice]")',100000); const ready=t();
  const gpu=await p.run(`(()=>{const g=document.createElement('canvas').getContext('webgl2');const e=g?.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'none'})()`);
  await p.run('document.querySelector("[data-choice=new]").click()'); await p.run('studio.tick(5)'); const ticked=t(); await p.picture(); const pic=t(); await p.picture(); const pic2=t(); await b.close(); const closed=t(); s.close();
  console.log(JSON.stringify({extra,q,ready,ticked,pic,pic2,closed,gpu,faults:p.faults.slice(0,2)})); } catch(e){ console.log(JSON.stringify({extra,q,at:t(),err:e.message.slice(0,300)})); } }
process.exit(0);
