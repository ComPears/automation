'use strict';
const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { trustedPr, signedParent, pipUpdate, npmUpdate, checkGate } = require('./dependency-gate.cjs');

function api(path, method = 'GET', body) {
  const cmd = ['api', '--method', method, path];
  if (body) cmd.push('--input', '-');
  const output = execFileSync('gh', cmd, { encoding: 'utf8', input: JSON.stringify(body),
    stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(output);
}

async function run(env, call = api, wait = sleep, output = appendFileSync) {
  const { GITHUB_REPOSITORY: repo, HEAD_SHA: trigger, PR_NUMBER: number } = env;
  if (!/^ComPears\/(compear|compear-backend|compears-data-wrangling|automation)$/.test(repo)) throw Error('Unknown repo');
  const name = repo.split('/')[1];
  const apply = env.APPLY === 'true';
  if (apply && (env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_ACTIONS !== 'true' ||
      !['workflow_dispatch','workflow_run'].includes(env.GITHUB_EVENT_NAME))) throw Error('Only trusted main workflows can apply');
  const request = (path, ...args) => call('repos/' + repo + '/' + path, ...args);
  let id;
  if (trigger && /^[a-f0-9]{40}$/.test(trigger)) {
    const matches = request('pulls?state=open&base=main&per_page=100').filter(p => p.head.sha === trigger);
    if (matches.length !== 1) return 'No matching open PR';
    id = matches[0].number;
  } else if (!trigger && /^[1-9]\d*$/.test(number)) {
    id = Number(number);
  } else throw Error('Provide exactly one PR number or workflow revision');
  const path = 'pulls/' + id;
  const pr = request(path), sha = trigger || pr.head.sha;
  if (!trustedPr(repo, pr, sha)) return 'Manual review: not an eligible Dependabot PR';
  const parent = signedParent(request(path + '/commits')[0], sha);
  if (!parent) return 'Manual review: commit provenance';
  const files = request(path + '/files?per_page=100');
  if (files.length !== pr.changed_files || files.some(f => f.status !== 'modified')) return 'Manual review: file set';
  const paths = files.map(f => f.filename).sort().join(',');
  const read = (file, rev) => {
    const result = request('contents/' + file + '?ref=' + rev);
    if (result.encoding !== 'base64') throw Error('Unexpected file encoding');
    return Buffer.from(result.content, 'base64').toString('utf8');
  };
  const json = (file, rev) => JSON.parse(read(file, rev));
  const eligible = name === 'compears-data-wrangling'
    ? paths === 'requirements.txt' && pipUpdate(read(paths, parent), read(paths, sha))
    : ['package-lock.json','package-lock.json,package.json'].includes(paths) &&
      npmUpdate(json('package.json', parent), json('package.json', sha),
                json('package-lock.json', parent), json('package-lock.json', sha));
  if (!eligible) return 'Manual review: unsupported or major dependency change';
  console.log('Verified Dependabot version changes for #' + id + ' at ' + sha);

  const getReviews = () => request(path + '/reviews?per_page=100');
  const optIn = name === 'compear' && env.APPROVE_FRONTEND === 'true';
  const veto = reviews => reviews.length >= 100 || reviews.some(r =>
    r.state === 'CHANGES_REQUESTED' || (optIn && r.state === 'DISMISSED' && r.commit_id === sha));
  if (veto(getReviews())) return 'Manual review: review history';
  const base = request('git/ref/heads/main').object.sha;
  if (base !== parent) {
    // No push, merge commit or admin override. Let Dependabot sign the fresh head and CI retest it.
    if (apply) {
      const comments = 'issues/' + id + '/comments';
      const marker = '<!-- dependency-rebase:' + sha + ' -->';
      const previous = request(comments + '?per_page=100');
      if (previous.length < 100 && !previous.some(c => c.body?.includes(marker)) && request(path).head.sha === sha)
        request(comments, 'POST', { body: '@dependabot rebase\n\n' + marker });
    }
    return 'Waiting for Dependabot to rebase on current main';
  }

  const check = () => {
    const runs = request('commits/' + sha + '/check-runs?per_page=100');
    const status = request('commits/' + sha + '/status?per_page=100');
    if (runs.total_count > runs.check_runs.length || status.statuses.length >= 100) return 'Incomplete checks';
    return checkGate(name, runs.check_runs, status.statuses);
  };
  let reason = check();
  // CI and CodeQL complete independently; external statuses can arrive slightly later.
  for (let i = 0; apply && reason && reason !== 'failed checks' && i < 6; i++) {
    await wait(15000);
    reason = check();
  }
  if (reason) return 'Not merged: ' + reason;
  if (!apply) return 'Dry run: eligible #' + id + ' at ' + sha;

  const fresh = (polling = false) => {
    const current = request(path);
    if (!trustedPr(repo, current, sha) || current.base.sha !== parent || (!current.mergeable && !polling) ||
        request('git/ref/heads/main').object.sha !== parent) throw Error('PR or base changed; re-evaluation required');
    return current;
  };
  if (name === 'compear') {
    const currentApproval = review => review.state === 'APPROVED' && review.commit_id === sha &&
      (review.user?.type === 'User' || (optIn && review.user?.login === 'github-actions[bot]'));
    const waiting = 'Waiting for required human review of #' + id;
    const reviews = getReviews();
    if (veto(reviews)) return 'Manual review: review history';
    if (!reviews.some(currentApproval)) {
      if (!optIn) return waiting;
      // Only a missing review can be resolved here. Never approve a stale PR,
      // override a hold, approve a failing run or execute code from the PR.
      if (fresh().mergeable_state !== 'blocked' || check()) return 'Not merged: review conditions changed';
      let review;
      try {
        review = request(path + '/reviews', 'POST', {
          event: 'APPROVE', commit_id: sha,
          body: 'Verified signed Dependabot package update, CI, security checks and Netlify preview at ' + sha + '.',
        });
      } catch (error) {
        if (/HTTP 403|not permitted to approve pull requests/i.test(String(error.stderr))) {
          return waiting + ' (Actions approval permission denied)';
        }
        throw error;
      }
      if (!currentApproval(review) || review.user.login !== 'github-actions[bot]') throw Error('Unexpected bot review');
    }
    // GitHub recalculates branch protection asynchronously after an approval.
    for (let i = 0; i < 5 && fresh(true).mergeable_state !== 'clean'; i++) await wait(2000);
    const latest = getReviews();
    if (veto(latest) || !latest.some(currentApproval) || fresh().mergeable_state === 'blocked') return waiting;
  }
  if (fresh().mergeable_state !== 'clean' || check()) throw Error('Not clean or checks changed; no bypass allowed');
  const result = request(path + '/merge', 'PUT', { sha, merge_method: 'squash' });
  if (!result.merged || !/^[0-9a-f]{40}$/.test(result.sha)) throw Error('GitHub did not confirm the merge');
  output(env.GITHUB_OUTPUT, 'merged_sha=' + result.sha + '\n');
  return 'Squash merged #' + id + ' at ' + result.sha;
}

if (require.main === module) run(process.env).then(message => {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
}).catch(error => {
  console.error(error.status ? 'GitHub request failed: ' + String(error.stderr).split('\n')[0].slice(0,200) : error.message);
  process.exitCode = 1;
});
module.exports = { run };
