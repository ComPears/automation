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

function frontendRun() {
  const writes = [], outputs = [];
  const state = { reviews:[], pull:{...pr}, checks:frontend, statuses };
  const env = { GITHUB_ACTIONS:'true', GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REF:'refs/heads/main',
    PR_NUMBER:'123', GITHUB_REPOSITORY:repo };
  const mock = (path, method, body) => {
    if (method) {
      writes.push({method,body});
      if (method === 'POST') {
        assert.ok(path.endsWith('pulls/123/reviews'));
        return state.submit(body);
      }
      assert.ok(path.endsWith('pulls/123/merge'));
      return {merged:true,sha};
    }
    const route = path.split(repo+'/')[1].split('?')[0];
    if (route.startsWith('contents/')) {
      const versions = path.endsWith(sha) ? next : prev;
      const content = (path.includes('lock') ? lock : pkg)(...versions);
      return { encoding:'base64', content:Buffer.from(JSON.stringify(content)).toString('base64') };
    }
    return { 'pulls/123':state.pull,'pulls/123/commits':[commit],'pulls/123/reviews':state.reviews,
      'pulls/123/files':['package.json','package-lock.json'].map(filename=>({filename,status:'modified'})),
      'git/ref/heads/main':{object:{sha:base}}, ['commits/'+sha+'/check-runs']:{check_runs:state.checks},
      ['commits/'+sha+'/status']:{statuses:state.statuses} }[route];
  };
  const execute = () => run(env,mock,async()=>{},(_,value)=>outputs.push(value));
  return {state,env,mock,execute,writes,outputs};
}

test('default frontend mode only accepts a human review for the exact revision', async () => {
  const {state,env,mock,execute,writes,outputs} = frontendRun();
  assert.match(await run(env,mock),/eligible/);
  assert.equal(writes.length,0);
  env.APPLY='true';
  await assert.rejects(run({...env,GITHUB_REF:'refs/heads/other'},mock),/trusted main/);
  const approval = {state:'APPROVED',commit_id:sha,user:{type:'User'}};
  for (const list of [[], [{...approval,commit_id:base}], [{...approval,user:{type:'Bot'}}], [{...approval,state:'DISMISSED'}]]) {
    state.reviews = list;
    assert.match(await execute(),/Waiting for required human review/);
  }
  state.reviews = [approval,{...approval,state:'CHANGES_REQUESTED'}];
  assert.match(await run(env,mock),/Manual review/);
  state.reviews = [approval];
  state.pull.mergeable_state = 'blocked';
  assert.match(await execute(),/Waiting for required human review/);
  assert.deepEqual(writes,[]);
  state.pull.mergeable_state = 'clean';
  await execute();
  assert.deepEqual(writes,[{method:'PUT',body:{sha,merge_method:'squash'}}]);
  assert.deepEqual(outputs,['merged_sha='+sha+'\n']);
});

function optedIn() {
  const context = frontendRun();
  const {state,env} = context;
  Object.assign(env,{APPLY:'true',APPROVE_FRONTEND:'true'});
  state.pull.mergeable_state = 'blocked';
  state.submit = body => {
    assert.equal(body.commit_id,sha);
    assert.equal(body.event,'APPROVE');
    const review = {state:'APPROVED',commit_id:sha,user:{type:'Bot',login:'github-actions[bot]'}};
    state.reviews = [review];
    state.pull.mergeable_state = 'clean';
    return review;
  };
  return context;
}

test('opt-in approves only the tested SHA, verifies the review and emits the merged SHA for deployment', async () => {
  const {execute,writes,outputs} = optedIn();
  assert.match(await execute(),/Squash merged/);
  assert.deepEqual(writes.map(x=>[x.method,x.body.commit_id || x.body.sha]),[['POST',sha],['PUT',sha]]);
  assert.deepEqual(outputs,['merged_sha='+sha+'\n']);
});

test('no automated review or merge on a dry run, hold, untrusted origin, review veto or incomplete CI', async () => {
  for (const change of [
    ({env})=>{env.APPLY='false';},
    ({state})=>{state.pull.labels=[{name:'hold'}];},
    ({state})=>{state.pull.head={...pr.head,ref:'dependabot/github_actions/codeql'};},
    ({state})=>{state.pull.head={...pr.head,repo:null};},
    ({state})=>{state.reviews=[{state:'CHANGES_REQUESTED'}];},
    ({state})=>{state.reviews=[{state:'DISMISSED',commit_id:sha}];},
    ({state})=>{state.statuses=[];},
    ({state})=>{state.checks=[...frontend,{...ok('additional'),conclusion:'failure'}];},
    ({state})=>{state.checks=frontend.slice(1);},
  ]) {
    const context = optedIn();
    change(context);
    await context.execute();
    assert.deepEqual(context.writes,[]);
    assert.deepEqual(context.outputs,[]);
  }
});

test('when Actions approvals are prohibited a human can still approve; no repeated bot reviews', async () => {
  const {state,execute,writes,outputs} = optedIn();
  state.submit = () => { throw Object.assign(Error('forbidden'),{stderr:'gh: Forbidden (HTTP 403)'}); };
  assert.match(await execute(),/Waiting for required human review.*permission denied/);
  assert.deepEqual(outputs,[]);
  state.reviews=[{state:'APPROVED',commit_id:sha,user:{type:'User'}}];
  state.pull.mergeable_state='clean';
  await execute();
  assert.deepEqual(writes.map(w=>w.method),['POST','PUT']);
});

test('a late veto, branch restriction, hold, changed SHA or failed check prevents releasing an approved PR', async () => {
  for (const change of [
    state=>{state.reviews.push({state:'CHANGES_REQUESTED'});},
    state=>{state.reviews=[];},
    state=>{state.pull.mergeable_state='blocked';},
    state=>{state.pull.labels=[{name:'hold'}];},
    state=>{state.pull.head={...pr.head,sha:base};},
    state=>{state.statuses=[];},
  ]) {
    const {state,execute,writes,outputs} = optedIn();
    const submit = state.submit;
    state.submit = body => {
      const approval = submit(body);
      change(state);
      return approval;
    };
    await execute().catch(error=>assert.match(error.message,/PR or base changed|Not clean/));
    assert.deepEqual(writes.map(w=>w.method),['POST']);
    assert.deepEqual(outputs,[]);
  }
});

test('retries reuse an existing Actions approval instead of submitting a second one', async () => {
  const {state,execute,writes} = optedIn();
  state.submit({commit_id:sha,event:'APPROVE'});
  await execute();
  assert.deepEqual(writes,[{method:'PUT',body:{sha,merge_method:'squash'}}]);
});
