const test = require('node:test');
const assert = require('node:assert/strict');
const { trustedPr, signedParent, pipUpdate, npmUpdate, checkGate } = require('../scripts/dependency-gate.cjs');
const { run } = require('../scripts/merge-dependency.cjs');
const repo = 'ComPears/compear', sha = 'a'.repeat(40), base = 'b'.repeat(40);
const pr = { user: { login: 'dependabot[bot]', id: 49699333 }, state: 'open', commits: 1, changed_files: 2,
  head: { repo: { full_name: repo }, sha, ref: 'dependabot/npm_and_yarn/group' },
  base: { ref: 'main', repo: { full_name: repo }, sha: base }, labels: [], mergeable: true, mergeable_state: 'clean' };
const commit = { sha, author: pr.user, committer: { login: 'web-flow' },
  commit: { verification: { verified: true } }, parents: [{ sha: base }] };
const pkg = (a,b) => ({ dependencies: { a, b } });
const lock = (a,b) => ({ lockfileVersion: 3, packages: { '': pkg(a,b), 'node_modules/a': {
  version: a.slice(1), resolved: 'https://registry.npmjs.org/a/-/a.tgz', integrity: 'sha512-abc=' } } });
const prev = ['^1.0.0','^2.0.0'], next = ['^1.1.1','^2.0.0'];
const ok = (name, slug = 'github-actions') => ({ name, conclusion: 'success', app: { slug } });
const frontend = [ok('Frontend shared CI / Shared test and build'), ok('Test and build'),
  ok('Analyze JavaScript and TypeScript'), ok('Shared security scan / Shared CodeQL analysis'),
  ok('CodeQL', 'github-advanced-security'), ok('Header rules - compear', 'netlify'), ok('Redirect rules - compear','netlify')];
const statuses = [{ context: 'netlify/compear/deploy-preview', state: 'success' }];

test('only signed, single-commit Dependabot PRs for the same repo, ecosystem, revision and main', () => {
  assert.ok(trustedPr(repo, pr, sha));
  for (const change of [{draft:true},{commits:2},{user:{...pr.user,id:0}},{labels:[{name:'hold'}]},
    {head:{...pr.head,repo:null}},{head:{...pr.head,ref:'dependabot/github_actions/checkout'}},
    {base:{...pr.base,ref:'other'}}]) assert.ok(!trustedPr(repo,{...pr,...change},sha));
  assert.ok(!trustedPr(repo,pr,base));
  assert.equal(signedParent(commit,sha),base);
  assert.equal(signedParent({...commit,commit:{verification:{verified:false}}},sha),null);
  assert.equal(signedParent({...commit,committer:null},sha),null);
});

test('rejects grouped majors, downgrades, scripts, new packages and changed registry URLs', () => {
  const valid = (versions, manifest = pkg(...versions), updated = lock(...versions)) =>
    npmUpdate(pkg(...prev),manifest,lock(...prev),updated);
  assert.ok(valid(next));
  for (const b of ['^3.0.0','^1.0.1','^2.1.0-beta.1','latest','~2.2.0']) assert.ok(!valid([next[0],b]));
  assert.ok(!valid(next,{...pkg(...next),scripts:{postinstall:'no'}}));
  assert.ok(!valid(next,{...pkg(...next),devDependencies:{x:'1.0.0'}}));
  const other = lock(...next);
  other.packages['node_modules/a'].resolved = 'https://example.com/a';
  assert.ok(!valid(next,pkg(...next),other));
});

test('pip only accepts forward same-major pins without options or new dependencies', () => {
  const before = '# packages\nplaywright==1.66.0\n';
  assert.ok(pipUpdate(before,before.replace('1.66.0','1.66.1')));
  for (const v of ['2.0.0','1.65.0','1.67.0a1','1.67.0 --index-url other','1.67.0\nother==1.0.0'])
    assert.ok(!pipUpdate(before,before.replace('1.66.0',v)));
});

test('requires successful named jobs from expected apps and both live scrapes', () => {
  assert.equal(checkGate('compear',frontend,statuses),null);
  assert.ok(checkGate('compear',frontend,[]));
  assert.ok(checkGate('compear',frontend.map(c=>({...c, app:{slug:'other'}})),statuses));
  assert.ok(checkGate('compear',[...frontend,{...ok('extra'),conclusion:'failure'}],statuses));
  const scrape = [ok('Scraper shared CI / Shared scraper regression'),ok('test'),ok('Analyze Python'),
    ok('Shared security scan / Shared CodeQL analysis'),ok('CodeQL','github-advanced-security'),
    ok('Full PLUS scrape (no publication)'),ok('Full Tesco scrape (no publication)')];
  assert.equal(checkGate('compears-data-wrangling',scrape,[]),null);
  assert.match(checkGate('compears-data-wrangling',scrape.slice(0,-1),[]),/Tesco/);
});

test('frontend merges only the human-reviewed SHA and never submits approvals', async () => {
  const writes = [], outputs = [];
  let reviews = [], mergeable_state = 'clean';
  const env = { GITHUB_ACTIONS:'true', GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REF:'refs/heads/main',
    PR_NUMBER:'123', GITHUB_REPOSITORY:repo };
  const mock = (path, method, body) => {
    if (method) {
      writes.push({method,body});
      return method === 'POST' ? {} : {merged:true,sha};
    }
    const route = path.split(repo+'/')[1].split('?')[0];
    if (route.startsWith('contents/')) {
      const versions = path.endsWith(sha) ? next : prev;
      const content = (path.includes('lock') ? lock : pkg)(...versions);
      return { encoding:'base64', content:Buffer.from(JSON.stringify(content)).toString('base64') };
    }
    return { 'pulls/123':{...pr,mergeable_state},'pulls/123/commits':[commit],'pulls/123/reviews':reviews,
      'pulls/123/files':['package.json','package-lock.json'].map(filename=>({filename,status:'modified'})),
      'git/ref/heads/main':{object:{sha:base}}, ['commits/'+sha+'/check-runs']:{check_runs:frontend},
      ['commits/'+sha+'/status']:{statuses} }[route];
  };
  assert.match(await run(env,mock),/eligible/);
  assert.equal(writes.length,0);
  env.APPLY='true';
  await assert.rejects(run({...env,GITHUB_REF:'refs/heads/other'},mock),/trusted main/);
  const approval = {state:'APPROVED',commit_id:sha,user:{type:'User'}};
  for (const list of [[], [{...approval,commit_id:base}], [{...approval,user:{type:'Bot'}}], [{...approval,state:'DISMISSED'}]]) {
    reviews = list;
    assert.match(await run(env,mock),/Waiting for required human review/);
  }
  reviews = [approval,{...approval,state:'CHANGES_REQUESTED'}];
  assert.match(await run(env,mock),/Manual review/);
  reviews = [approval];
  mergeable_state = 'blocked';
  assert.match(await run(env,mock),/Waiting for required human review/);
  assert.deepEqual(writes,[]);
  mergeable_state = 'clean';
  await run(env,mock,async()=>{},(_,value)=>outputs.push(value));
  assert.deepEqual(writes,[{method:'PUT',body:{sha,merge_method:'squash'}}]);
  assert.deepEqual(outputs,['merged_sha='+sha+'\n']);
});
