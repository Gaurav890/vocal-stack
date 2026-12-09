import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { LINES } from '../examples/browser-playback/src/reply.ts';
import inspectorConfig from '../tests/browser/vite.config.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, '.artifacts/demo');
const starter = join(root, 'examples/browser-playback');
const playbackLinks =
  '<nav class="demo-links" aria-label="Demo resources">' +
  '<a href="./inspect/">Open the turn inspector</a>' +
  '<a href="https://github.com/Gaurav890/vocal-stack/tree/main/examples/browser-playback">View starter code</a></nav>';
const policy = (connect) =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; connect-src ${connect}; base-uri 'none'; form-action 'none'">`;

await build({
  configFile: false,
  root: join(starter, 'src'),
  publicDir: false,
  base: './',
  resolve: inspectorConfig.resolve,
  build: {
    outDir: output,
    emptyOutDir: true,
    lib: {
      entry: join(starter, 'src/hosted.ts'),
      formats: ['es'],
      fileName: 'playback',
    },
  },
});

const playbackHtml = await readFile(join(starter, 'public/index.html'), 'utf8');
await mkdir(join(output, 'audio'));
await Promise.all([
  writeFile(
    join(output, 'index.html'),
    playbackHtml
      .replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n    ${policy("'self'")}`)
      .replace('./client.js', './playback.js')
      .replace('<!-- demo-navigation -->', playbackLinks)
  ),
  cp(join(starter, 'public/style.css'), join(output, 'style.css')),
  ...Object.keys(LINES).map((name) =>
    cp(join(starter, 'audio', `${name}.mp3`), join(output, 'audio', `${name}.mp3`))
  ),
]);

const inspector = join(output, 'inspect');
await build({
  ...inspectorConfig,
  configFile: false,
  base: './',
  build: { outDir: inspector, emptyOutDir: true },
});
const inspectorHtml = join(inspector, 'index.html');
await writeFile(
  inspectorHtml,
  (await readFile(inspectorHtml, 'utf8'))
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n    ${policy("'none'")}`)
    .replace(
      '</header>',
      '<nav aria-label="Demo resources"><a href="../">Try audible playback</a></nav></header>'
    )
);
