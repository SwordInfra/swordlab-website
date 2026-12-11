import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';

const root=new URL('../.github/workflows/',import.meta.url);
const approved=new Map([
  ['ci.yml',['push','pull_request']],
  ['production-registration.yml',['workflow_dispatch']],
  ['windows-authorization.yml',['pull_request','workflow_dispatch']],
  ['windows-silent-refresh-experiment.yml',['pull_request','workflow_dispatch']],
]);
const approvedActions=new Set(['actions/checkout','actions/setup-node','actions/upload-artifact']);
const approvedRunners=new Set(['ubuntu-24.04','windows-2025']);
// Only the secretless Website browser job may cache public runtime assets.
const browserCacheAction='actions/cache@5a3ec84eff668545956fd18022155c47e93e2684';
const browserCachePaths=new Set(['~/.cache/ms-playwright','~/.cache/swordlab-ci/fonts']);

// A conservative source-policy regression for our deliberately simple YAML
// workflows, not a general YAML parser or a trust boundary for unreviewed PRs.
export function validateWorkflow(name,source){
  const lines=source.split(/\r?\n/).map(line=>line.replace(/\s+#.*$/,''));
  let normalized=lines.join('\n');
  // The separately dispatched main-only production probe may consume only
  // the owner's existing test-invitation secret. PR CI remains secretless.
  if(name==='production-registration.yml'){
    assert.match(normalized,/^    if: github\.repository == 'SwordInfra\/swordlab-website' && github\.ref == 'refs\/heads\/main'$/m);
    assert.match(normalized,/^        env:\n          SWORDLAB_TEST_INVITE_CODE: \$\{\{ secrets\.SWORDLAB_TEST_INVITE_CODE \}\}\n        run: node scripts\/production-registration\.mjs$/m);
    assert.doesNotMatch(normalized,/upload-artifact/);
    normalized=normalized.replace(/^          SWORDLAB_TEST_INVITE_CODE: \$\{\{ secrets\.SWORDLAB_TEST_INVITE_CODE \}\}$/m,'');
  }
  const events=normalized.match(/^on:\s*\n((?:[ \t]+[^\n]*\n)+)/m)?.[1]??'';
  assert.deepEqual([...events.matchAll(/^ {2}([\w_]+):\s*$/gm)].map(x=>x[1]),approved.get(name),name+' events');
  assert.equal((normalized.match(/^\s*permissions\s*:/gm)??[]).length,1,name+' no job-level grants');
  assert.match(normalized,/^permissions:\n  contents: read\n(?=\S)/m,name+' read-only permissions');
  assert.doesNotMatch(normalized,/\b(?:pull_request_target|workflow_run|self-hosted)\b|\bsecrets\s*[.\[]|^\s*(?:environment|container|services):/m,name+' no privileged execution or secrets');
  for(const match of normalized.matchAll(/^\s*runs-on:\s*([^\n]+)$/gm))assert.ok(approvedRunners.has(match[1].trim()),name+' runner');
  for(const match of normalized.matchAll(/^\s*(?:-\s+)?uses:\s*([^\n]+)$/gm)){
    const action=/^([\w-]+\/[\w-]+)@([a-f0-9]{40})$/.exec(match[1].trim());
    assert.ok(action&&(approvedActions.has(action[1])||
      name==='ci.yml'&&match[1].trim()===browserCacheAction),name+' approved SHA-pinned action');
  }
  const cacheUses=[...normalized.matchAll(/^\s*- uses: actions\/cache@[^\n]+$/gm)];
  const cacheSteps=[...normalized.matchAll(/^      - uses: actions\/cache@[a-f0-9]{40}\n        with:\n          path: ([^\n]+)\n          key: [^\n]+$/gm)];
  assert.equal(cacheSteps.length,cacheUses.length,name+' explicit cache path and key');
  for(const step of cacheSteps){
    const job=normalized.slice(0,step.index).match(/^ {2}[\w-]+:$/gm)?.at(-1);
    assert.ok(name==='ci.yml'&&job==='  browser:'&&browserCachePaths.has(step[1]),name+' public browser cache only');
  }
  for(const checkout of normalized.matchAll(/^\s*- uses: actions\/checkout@[^\n]+\n([\s\S]*?)(?=^\s*- (?:uses:|run:)|^ {0,4}\S|$(?![\s\S]))/gm)){
    assert.match(checkout[1],/^\s+persist-credentials: false\s*$/m,name+' checkout credential persistence');
  }
}

test('every public CI workflow is reviewed and follows the unprivileged execution policy',()=>{
  const files=readdirSync(root).filter(name=>/\.ya?ml$/.test(name)).sort();
  assert.deepEqual(files,[...approved.keys()].sort());
  for(const file of files)validateWorkflow(file,readFileSync(new URL(file,root),'utf8'));
});

test('workflow policy rejects representative unsafe configuration changes',()=>{
  const name='ci.yml',source=readFileSync(new URL(name,root),'utf8');
  for(const changed of [
    source.replace('  pull_request:', '  pull_request_target:'),
    source.replace('  contents: read','  contents: write'),
    source.replace('    runs-on: ubuntu-24.04','    runs-on: self-hosted'),
    source.replace('persist-credentials: false','persist-credentials: true'),
    source.replace(/actions\/checkout@[a-f0-9]{40}/,'actions/checkout@v4'),
    source.replace('    runs-on: ubuntu-24.04','    environment: production\n    runs-on: ubuntu-24.04'),
    source.replace('      - run: npm ci','      - run: echo $'+'{{ secrets.EXAMPLE }}'),
    source.replace(browserCacheAction,'actions/cache@v4'),
    source.replace('path: ~/.cache/ms-playwright','path: ~/.ssh'),
    source.replace('  pull_request:','  pull_request:\n  workflow_dispatch:'),
  ])assert.throws(()=>validateWorkflow(name,changed));
});

test('browser cache is not approved for other workflows or the unit test job',()=>{
  const source=readFileSync(new URL('ci.yml',root),'utf8');
  const step=source.match(/      - uses: actions\/cache@[^\n]+[^]*?          key: [^\n]+\n/)[0];
  const other=readFileSync(new URL('windows-authorization.yml',root),'utf8');
  assert.throws(()=>validateWorkflow('windows-authorization.yml',other.replace('    steps:\n','    steps:\n'+step)));
  const misplaced=source.replace(step,'').replace('      - run: npm ci',step+'      - run: npm ci');
  assert.throws(()=>validateWorkflow('ci.yml',misplaced));
});


test('production probe cannot run with PR events, another secret or an untrusted ref',()=>{
 const name='production-registration.yml',source=readFileSync(new URL(name,root),'utf8');
 for(const changed of [
  source.replace("refs/heads/main","refs/heads/feature"),
  source.replace('  workflow_dispatch:', '  pull_request:'),
  source.replace('secrets.SWORDLAB_TEST_INVITE_CODE','secrets.OTHER'),
  source.replace('run: node scripts/production-registration.mjs','run: echo $'+'{{ secrets.OTHER }}'),
  source.replace('    runs-on: ubuntu-24.04','    environment: production\n    runs-on: ubuntu-24.04'),
 ])assert.throws(()=>validateWorkflow(name,changed));
});
