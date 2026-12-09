import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('Website CI validates PR revisions once and validates main after merge', () => {
  assert.match(workflow, /^  push:\n    branches: \[main\]$/m);
  assert.match(workflow, /^  pull_request:$/m);
  assert.match(workflow, /^  cancel-in-progress: true$/m);
  assert.match(workflow, /^  test:$/m);
  assert.match(workflow, /^  browser:$/m);
});

test('Browser CI caches the pinned headless Chromium and fonts without apt setup', () => {
  assert.match(workflow, /playwright@1\.56\.1/);
  assert.match(workflow, /playwright install chromium --only-shell/);
  assert.match(workflow, /path: ~\/\.cache\/ms-playwright/);
  assert.match(workflow, /scripts\/ci-install-cjk-fonts\.sh/);
  assert.doesNotMatch(workflow, /apt-get|--with-deps/);
  assert.match(workflow, /run: node scripts\/browser-test\.mjs/);
  assert.match(workflow, /name: swordlab-page-preview/);
});
