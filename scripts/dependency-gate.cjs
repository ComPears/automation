'use strict';

// This runs on the trusted default branch. Never install or execute PR content.
const { isDeepStrictEqual: same } = require('node:util');
const { organization, repositories } = require('../policy/dependabot.json');

function version(value, range = false) {
  const match = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match || (!range && match[1])) return;
  return { prefix: match[1], major: Number(match[2]), minor: Number(match[3]), patch: Number(match[4]) };
}

function allowedBump(before, after, range = false) {
  const a = version(before, range), b = version(after, range);
  return !!a && !!b && a.prefix === b.prefix && a.major === b.major &&
    (b.minor > a.minor || (b.minor === a.minor && b.patch > a.patch));
}

function pipUpdate(before, after) {
  const original = before.split('\n'), next = after.split('\n');
  if (original.length !== next.length) return false;
  let changed = false;
  for (const [i, line] of original.entries()) {
    if (line === next[i]) continue;
    const pin = /^([a-zA-Z0-9._-]+)==(\d+\.\d+\.\d+)$/;
    const a = pin.exec(line), b = pin.exec(next[i]);
    if (!a || !b || a[1] !== b[1] || !allowedBump(a[2], b[2])) return false;
    changed = true;
  }
  return changed;
}

function npmUpdate(before, after, oldLock, newLock) {
  const allowed = ['dependencies', 'devDependencies', 'optionalDependencies'];
  function directOnly(a, b) {
    const expected = structuredClone(a);
    for (const group of allowed) {
      for (const [name, current] of Object.entries(a[group] || {})) {
        const next = b[group]?.[name];
        if (next === current) continue;
        if (!allowedBump(current, next, true)) return false;
        expected[group][name] = next;
      }
    }
    return same(expected, b);
  }
  const { packages: oldPackages, ...oldMeta } = oldLock;
  const { packages, ...meta } = newLock;
  if (meta.lockfileVersion !== 3 || !same(oldMeta, meta) || !directOnly(before, after) ||
      !directOnly(oldPackages[''], packages[''])) return false;
  if (allowed.some(k => !same(after[k], packages[''][k]))) return false;
  let upgraded = false;
  for (const [path, entry] of Object.entries(packages)) {
    const old = oldPackages[path];
    if (!path || same(old, entry)) continue;
    if (!path.startsWith('node_modules/') || !/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved) ||
        !/^sha512-[\w+/]+=*$/.test(entry.integrity) || entry.link) return false;
    if (!old) continue; // new transitive package; the root manifest cannot add dependencies
    if (old.version === entry.version) {
      if (old.integrity !== entry.integrity || old.resolved !== entry.resolved) return false;
    } else {
      if (!allowedBump(old.version, entry.version)) return false;
      upgraded = true;
    }
  }
  return upgraded;
}

function trustedPr(repo, pr, sha) {
  const name = repo.split('/')[1];
  if (!Object.hasOwn(repositories, name) || repo !== organization + '/' + name) return false;
  const prefix = repositories[name].ecosystem === 'pip' ? 'pip' : 'npm_and_yarn';
  return pr.state === 'open' && !pr.draft && pr.user.login === 'dependabot[bot]' && pr.user.id === 49699333 &&
    pr.base.repo.full_name === repo && pr.head.repo?.full_name === repo && pr.base.ref === 'main' &&
    pr.head.ref.startsWith('dependabot/' + prefix + '/') && pr.head.sha === sha && pr.commits === 1 &&
    !pr.labels.some(label => /^(?:hold|do not merge|no-automerge)$/i.test(label.name));
}

function signedParent(commit, sha) {
  if (commit.sha !== sha || commit.author?.login !== 'dependabot[bot]' ||
      commit.committer?.login !== 'web-flow' || !commit.commit.verification.verified ||
      commit.parents.length !== 1) return null;
  return commit.parents[0].sha;
}

const required = {
  compear: ['Frontend shared CI / Shared test and build', 'Test and build', 'Analyze JavaScript and TypeScript'],
  'compear-backend': ['Backend shared CI / Shared test and build', 'Test and build', 'Analyze JavaScript and TypeScript'],
  'compears-data-wrangling': ['Scraper shared CI / Shared scraper regression', 'test', 'Analyze Python',
    'Full PLUS scrape (no publication)', 'Full Tesco scrape (no publication)'],
  automation: ['validate', 'security / Shared CodeQL analysis'],
};
function checkGate(repo, checks, statuses) {
  const jobs = [...required[repo]];
  if (repo !== 'automation') jobs.push('Shared security scan / Shared CodeQL analysis');
  const expected = jobs.map(name => ['github-actions', name]);
  if (repo !== 'automation') expected.push(['github-advanced-security', 'CodeQL']);
  if (repo === 'compear') expected.push(['netlify', 'Header rules - compear'], ['netlify', 'Redirect rules - compear']);
  const missing = expected.filter(([app, name]) =>
    !checks.some(c => c.app?.slug === app && c.name === name && c.conclusion === 'success')).map(([,name]) => name);
  if (repo === 'compear' && !statuses.some(s => s.context === 'netlify/compear/deploy-preview' && s.state === 'success')) {
    missing.push('Netlify preview');
  }
  const failed = checks.filter(c => !['success', 'neutral', 'skipped', null].includes(c.conclusion));
  if (failed.length || statuses.some(s => ['failure','error'].includes(s.state))) return 'failed checks';
  if (missing.length) return 'waiting for ' + missing.join(', ');
  if (checks.some(c => !c.conclusion) || statuses.some(s => s.state !== 'success')) return 'checks pending';
  return null;
}

module.exports = { allowedBump, pipUpdate, npmUpdate, trustedPr, signedParent, checkGate };
