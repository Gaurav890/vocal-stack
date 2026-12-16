import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function run(command, arguments_, cwd) {
  const result = spawnSync(command, arguments_, { cwd, encoding: 'utf8', stdio: 'pipe' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout;
}

const root = process.cwd();
const artifactDirectory = join(root, '.artifacts');
mkdirSync(artifactDirectory, { recursive: true });
const packed = spawnSync('npm', ['pack', '--json', '--pack-destination', artifactDirectory], {
  cwd: root,
  encoding: 'utf8',
});
if (packed.status !== 0) throw new Error(packed.stderr || 'Unable to pack vocal-stack');
const tarball = join(artifactDirectory, JSON.parse(packed.stdout)[0].filename);

for (const exampleRoot of ['examples', 'stackblitz-demos']) {
  for (const entry of readdirSync(join(root, exampleRoot), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, exampleRoot, entry.name);
    if (!readdirSync(directory).includes('package.json')) continue;
    run(
      'npm',
      [
        'install',
        '--no-save',
        '--package-lock=false',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        tarball,
      ],
      directory
    );
    for (const file of readdirSync(directory).filter((file) => file.endsWith('.js'))) {
      run(process.execPath, ['--check', file], directory);
    }
    if (exampleRoot === 'stackblitz-demos') run('npm', ['run', 'build'], directory);
    if (entry.name === 'browser-playback') run('npm', ['test'], directory);
  }
}

const typescript = join(root, 'node_modules', '.bin', 'tsc');
for (const entry of readdirSync(join(root, 'recipes'), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = join(root, 'recipes', entry.name);
  if (!readdirSync(directory).includes('package.json')) continue;
  const isolatedDirectory = mkdtempSync(join(tmpdir(), `vocal-stack-${entry.name}-`));
  try {
    cpSync(directory, isolatedDirectory, {
      recursive: true,
      filter: (source) => !source.split('/').includes('node_modules'),
    });
    run(
      'npm',
      [
        'install',
        '--no-save',
        '--package-lock=false',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        tarball,
      ],
      isolatedDirectory
    );
    run(
      typescript,
      [
        '--noEmit',
        '--ignoreConfig',
        '--strict',
        '--skipLibCheck',
        '--target',
        'ES2022',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--lib',
        'ES2022,DOM',
        'index.ts',
      ],
      isolatedDirectory
    );
  } finally {
    rmSync(isolatedDirectory, { recursive: true, force: true });
  }
}

const quickstartDirectory = mkdtempSync(join(tmpdir(), 'vocal-stack-v2-quickstart-'));
try {
  cpSync(join(root, 'examples', 'v2-quickstart.ts'), join(quickstartDirectory, 'index.ts'));
  run(
    'npm',
    [
      'install',
      '--no-save',
      '--package-lock=false',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      tarball,
    ],
    quickstartDirectory
  );
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const quickstart = readme.match(
    /<!-- ci:run quickstart -->\r?\n```js\r?\n([\s\S]+?)\r?\n```\r?\n\r?\n```text\r?\n([\s\S]+?)\r?\n```/u
  );
  if (!quickstart) throw new Error('README quickstart code or expected output is missing');
  const [, source, expected] = quickstart;
  writeFileSync(join(quickstartDirectory, 'voice-demo.mjs'), source);
  const actual = run(process.execPath, ['voice-demo.mjs'], quickstartDirectory).trim();
  if (actual !== expected.replaceAll('\r\n', '\n').trim()) {
    throw new Error(`README quickstart output differs from the documented result:\n${actual}`);
  }
  run(
    typescript,
    [
      '--ignoreConfig',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--lib',
      'ES2022,DOM',
      'index.ts',
    ],
    quickstartDirectory
  );
  writeFileSync(
    join(quickstartDirectory, 'verify.mjs'),
    `import assert from 'node:assert/strict';
import { runQuickstart } from './index.js';
assert.equal(await runQuickstart(async () => {}), 'Let me check the guide.');
const cause = new Error('Simulated playback failure');
await assert.rejects(
  runQuickstart(async () => { throw cause; }),
  (error) => error.code === 'VOICE_PLAYBACK_FAILED' && error.cause === cause
);
assert.equal(await runQuickstart(async () => assert.fail('unexpected playback'), AbortSignal.abort()), '');
const session = new AbortController();
assert.equal(await runQuickstart(() => {
  session.abort();
  return new Promise(() => {});
}, session.signal), '');
`
  );
  run(process.execPath, ['verify.mjs'], quickstartDirectory);
} finally {
  rmSync(quickstartDirectory, { recursive: true, force: true });
}

process.stdout.write('all examples and recipes passed against the packed artifact\n');
