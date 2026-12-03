import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

const workflows = new URL('../.github/workflows/', import.meta.url);
const expected = new Map([
  ['ci.yml', [['artifacts/*.png']]],
  ['windows-authorization.yml', [
    ['artifacts/windows-authorization/*.json', 'artifacts/windows-authorization/*.txt', 'artifacts/windows-authorization/*.html', 'artifacts/windows-authorization/*.png'],
    ['artifacts/windows-default-profile/*.json', 'artifacts/windows-default-profile/*.txt'],
  ]],
  ['windows-silent-refresh-experiment.yml', [['artifacts/windows-authorization/*.json', 'artifacts/windows-authorization/*.txt', 'artifacts/windows-authorization/*.html', 'artifacts/windows-authorization/*.png']]],
]);

test('CI publishes only explicitly approved evidence files with seven-day retention', () => {
  for (const file of readdirSync(workflows).filter(name => /\.ya?ml$/.test(name))) {
    const source = readFileSync(new URL(file, workflows), 'utf8');
    const uploads = [...source.matchAll(/^\s*- uses: actions\/upload-artifact@[^\n]+\n([\s\S]*?)(?=^\s*- (?:uses:|run:)|^ {0,4}\S|$(?![\s\S]))/gm)];
    const allowed = expected.get(file) ?? [];
    assert.equal(uploads.length, allowed.length, file);
    for (const [i, upload] of uploads.entries()) {
      const config = upload[1];
      assert.match(config, /^\s+retention-days: 7\s*$/m, file);
      assert.match(config, /^\s+include-hidden-files: false\s*$/m, file);
      const paths = config.match(/^\s+path: \|\n((?:[ \t]+artifacts\/[^\n]+\n)+)/m)?.[1]?.trim().split('\n').map(line => line.trim());
      assert.deepEqual(paths, allowed[i], file);
    }
  }
});
