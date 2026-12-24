/**
 * The build. `vite build` makes dist/ (a page and its files). `vite build --mode page` makes dist/play.html, one file that opens with a
 * double click. `vite build --mode studio` is the build the studio tests: it has the door src/kit/bridge.ts, which no released build has.
 * A module that is off in modules.json is a constant `false` here, so the bundler leaves it and its library out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const modules = JSON.parse(fs.readFileSync(new URL('./modules.json', import.meta.url), 'utf8')) as Record<string, { on: boolean }>;
const on = Object.fromEntries(Object.entries(modules).map(([name, m]) => [`MODULES.${name}`, JSON.stringify(m.on === true)]));

/** Puts the script and the styles into the page itself: a browser loads no module from a file:// address. */
const onePage = (): Plugin => ({
  name: 'one-page',
  enforce: 'post',
  // After every other step: Vite writes its last words into the script only then.
  generateBundle: {
    order: 'post',
    handler(_, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset') return;
      let html = String(page.source);
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          const code = item.code.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
          html = html
            .replace(/<script type="module"[^>]*><\/script>/, '')
            .replace('</body>', () => `<script type="module">${code}</script></body>`);
        } else if (file.endsWith('.css'))
          html = html.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${String(item.source)}</style>`);
        else continue;
        delete bundle[file];
      }
      delete bundle['index.html'];
      this.emitFile({ type: 'asset', fileName: 'play.html', source: html });
    },
  },
});

export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    ...on,
    MODULES_ON: JSON.stringify(Object.fromEntries(Object.entries(modules).map(([name, m]) => [name, m.on === true]))),
    STUDIO_BRIDGE: JSON.stringify(mode === 'studio' || mode === 'development'),
  },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  build: {
    target: 'es2023',
    modulePreload: false,
    emptyOutDir: mode !== 'page',
    chunkSizeWarningLimit: 6000,
    assetsInlineLimit: mode === 'page' ? 100_000_000 : 4096,
    rolldownOptions: { output: { codeSplitting: mode !== 'page' } },
  },
  plugins: mode === 'page' ? [onePage()] : [],
}));
