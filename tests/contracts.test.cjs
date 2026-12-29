const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { policy, configFor, render } = require('../scripts/dependency-policy.cjs');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const workflow = p => YAML.parse(read(`.github/workflows/${p}.yml`));

test('one policy renders valid configs for only the four allowlisted repositories', () => {
  assert.deepEqual(Object.keys(policy.repositories), ['compear', 'compear-backend', 'compears-data-wrangling', 'automation']);
  assert.throws(() => configFor('../other-repo'));
  for (const repo of Object.keys(policy.repositories)) {
    assert.deepEqual(YAML.parse(render(repo)), configFor(repo));
    assert.deepEqual(YAML.parse(render(repo), { version: '1.1' }), configFor(repo));
    assert.equal(configFor(repo).version, 2);
  }
});
test('routine production/dev updates are grouped, with majors excluded', () => {
  for (const repo of Object.keys(policy.repositories)) for (const entry of configFor(repo).updates) {
    assert.deepEqual(Object.values(entry.groups)[0]['update-types'], ['minor', 'patch']);
    assert.deepEqual(Object.values(entry.groups)[0].patterns, ['*']);
    assert.equal(Object.values(entry.groups)[0]['dependency-type'], undefined);
    assert.equal(entry['open-pull-requests-limit'], 3);
    assert.equal(entry.schedule.timezone, 'America/Chicago');
    assert.equal(entry.schedule.interval, 'weekly');
  }
});
test('security groups and the existing deferred MUI migration remain explicit', () => {
  for (const repo of Object.keys(policy.repositories)) for (const entry of configFor(repo).updates) {
    const group = entry['package-ecosystem'] === 'github-actions' ? 'security-actions' : 'security-updates';
    assert.equal(Object.values(entry.groups)[0]['applies-to'], 'version-updates');
    assert.equal(entry.groups[group]['applies-to'], 'security-updates');
    assert.deepEqual(entry.groups[group].patterns, ['*']);
    assert.equal(entry['insecure-external-code-execution'], undefined);
  }
  assert.deepEqual(configFor('compear').updates[0].ignore.map(x => x['dependency-name']), ['@mui/material', '@mui/icons-material']);
});
test('external actions are immutable; shared workflows cannot deploy or inherit every secret', () => {
  for (const name of fs.readdirSync(path.join(root, '.github/workflows'))) {
    const raw = read(`.github/workflows/${name}`), w = YAML.parse(raw);
    assert.equal(w.on.pull_request_target, undefined);
    for (const job of Object.values(w.jobs)) for (const step of job.steps || []) {
      if (step.uses && !step.uses.startsWith('./')) assert.match(step.uses, /@[a-f0-9]{40}$/);
    }
    if (['node-ci.yml', 'python-ci.yml', 'codeql.yml'].includes(name)) {
      assert.ok(Object.hasOwn(w.on, 'workflow_call'));
      assert.doesNotMatch(raw, /NETLIFY_AUTH_TOKEN|RENDER_DEPLOY_HOOK|secrets: inherit|git push/);
    }
  }
});
test('automated review is off by default and limited to the opted-in frontend', () => {
  const w = workflow('dependency-merge');
  assert.equal(w.on.workflow_call.inputs.approve_frontend.default, false);
  const env = w.jobs.gate.steps.find(step => step.id === 'decide').env;
  assert.match(env.APPROVE_FRONTEND, /github.repository == 'ComPears\/compear' && inputs.approve_frontend/);
  assert.match(env.APPLY, /vars.DEPENDENCY_AUTOMERGE == 'true'/);
});
test('Node checks retain caller runtimes, real DB, audit, memory and artifact gates', () => {
  const w = workflow('node-ci'), steps = w.jobs.validate.steps;
  assert.equal(steps.find(s => s.uses?.startsWith('actions/setup-node@')).with['node-version-file'], '.nvmrc');
  assert.match(steps[0].run, /frontend\|backend/);
  assert.match(w.jobs.validate.services.postgres.image, /inputs.project == 'backend'/);
  assert.equal(steps.find(s => s.name === 'Backend regression tests with disposable PostgreSQL').run, 'npm test');
  assert.equal(steps.find(s => s.name === 'Frontend regression tests').run, 'npm run test:run');
  assert.ok(steps.some(s => s.run === 'npm audit'));
  assert.ok(steps.some(s => s.run === 'npm run test:memory'));
  assert.equal(steps.find(s => s.uses?.startsWith('actions/upload-artifact@')).with.name, 'frontend-dist');
});
test('Python checks preserve CA bootstrap, buffered regressions and catalog gates', () => {
  const steps = workflow('python-ci').jobs.validate.steps;
  assert.ok(steps.some(s => s.uses === './.github/actions/setup-secure-runtime'));
  assert.ok(steps.some(s => s.run?.includes('python scripts/verify_secure_runtime.py')));
  assert.ok(steps.some(s => s.run?.includes('python -m pip_audit')));
  assert.ok(steps.some(s => s.run === 'python -m unittest discover -s tests -t . -v -b'));
  assert.ok(steps.some(s => s.run === 'python scripts/validate_products.py'));
});
test('policy sync is opt-in and contains no merge, force-push or settings mutation', () => {
  const script = read('scripts/sync-policy.cjs');
  assert.match(script, /const write = args.includes\('--open-prs'\)/);
  assert.match(script, /if \(!write\) continue/);
  assert.match(script, /Refusing to overwrite/);
  assert.doesNotMatch(script, /--force|secrets\/|\/settings|\/merge/);
  const w = workflow('check-policy-drift');
  assert.equal(w.permissions.contents, 'read');
  assert.ok(w.jobs.check.steps.some(s => s.run?.includes('--report-only')));
});
test('detects the legacy production/dev bot split without trusting user branches', () => {
  const { legacyGroups } = require('../scripts/sync-policy.cjs');
  const pr = (number, name, login = 'dependabot[bot]') => ({
    number, user: { login }, head: { ref: 'dependabot/npm_and_yarn/' + name + '-abc' },
  });
  assert.deepEqual(legacyGroups([
    pr(119, 'production-dependencies'), pr(120, 'development-dependencies'),
    pr(121, 'production-dependencies', 'someone'), pr(122, 'routine-dependencies'),
    pr(123, 'security-updates'),
  ]), [119, 120]);
});
