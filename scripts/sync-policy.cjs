// Read-only by default. Explicit --open-prs creates only allowlisted config PRs.
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { policy, render } = require('./dependency-policy.cjs');
function gh(args, input) {
  const result = spawnSync('gh', args, { input, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.trim() || `gh exited ${result.status}`);
  return result.stdout.trim();
}
function api(endpoint, method = 'GET', body) {
  return JSON.parse(gh(['api', '--method', method, endpoint, ...(body ? ['--input', '-'] : [])], body ? JSON.stringify(body) : undefined));
}
function fileAt(repo, branch) {
  const data = api(`repos/ComPears/${repo}/contents/.github/dependabot.yml?ref=${encodeURIComponent(branch)}`);
  return { sha: data.sha, text: Buffer.from(data.content, 'base64').toString('utf8') };
}
// The updater may keep using a legacy split even when main contains the
// generated policy. Check bot identity and branch prefixes, not PR titles.
function legacyGroups(pulls) {
  return pulls.filter(pr => pr.user?.login === 'dependabot[bot]' &&
    /^dependabot\/(npm_and_yarn|pip)\/(production|development)-dependencies-/.test(pr.head?.ref))
    .map(pr => pr.number).filter(Number.isSafeInteger);
}
function main() {
  const args = process.argv.slice(2);
  if (args.some(x => !['--open-prs', '--report-only'].includes(x))) throw new Error('Only --open-prs or --report-only are supported');
  const write = args.includes('--open-prs');
  if (write) console.log(`Authenticated GitHub author: ${api('user').login}`);
  let drift = false;
  for (const repo of Object.keys(policy.repositories).filter(x => x !== 'automation')) {
    if (!write) {
      const split = legacyGroups(api(`repos/ComPears/${repo}/pulls?state=open&per_page=100`));
      if (split.length) {
        console.warn(`::warning::${repo}: legacy split Dependabot groups still open (#${split.join(', #')}). Check the latest updater log before merging.`);
        drift = true;
      }
    }
    const desired = render(repo), live = fileAt(repo, 'main');
    if (live.text === desired) { console.log(`${repo}: current`); continue; }
    drift = true;
    console.log(`${repo}: shared policy update needed`);
    if (!write) continue;
    if (!api(`repos/ComPears/${repo}`).permissions?.push) throw new Error(`No push authority for ${repo}`);
    const digest = createHash('sha256').update(desired).digest('hex').slice(0, 12);
    const branch = `chore/shared-dependency-policy-${digest}`;
    const existing = api(`repos/ComPears/${repo}/git/matching-refs/heads/${branch}`);
    if (existing.some(ref => ref.ref === `refs/heads/${branch}`)) {
      if (fileAt(repo, branch).text !== desired) throw new Error(`Refusing to overwrite an existing different branch: ${branch}`);
    } else {
      const base = api(`repos/ComPears/${repo}/git/ref/heads/main`).object.sha;
      api(`repos/ComPears/${repo}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha: base });
      api(`repos/ComPears/${repo}/contents/.github/dependabot.yml`, 'PUT', {
        branch, sha: live.sha, content: Buffer.from(desired).toString('base64'), message: 'chore: sync shared Dependabot policy',
      });
    }
    const prs = api(`repos/ComPears/${repo}/pulls?state=open&head=${encodeURIComponent(`ComPears:${branch}`)}`);
    if (prs.length) console.log(prs[0].html_url);
    else console.log(api(`repos/ComPears/${repo}/pulls`, 'POST', {
      base: 'main', head: branch, title: 'chore: sync shared dependency policy',
      body: `Generated from the reviewed policy in ComPears/automation (${digest}).\n\nGroups routine updates, preserves separate majors and urgent security updates. No merge, deployment, secret or repository-setting changes.`,
    }).html_url);
  }
  if (drift && !write && !args.includes('--report-only')) process.exitCode = 1;
}
module.exports = { legacyGroups };
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
