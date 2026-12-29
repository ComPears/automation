# Compears shared automation

## Guarded dependency merges

Each repo calls `dependency-merge.yml` from its default branch after PR checks,
or via **Guarded dependency updates** → **Run workflow** on main. Enter a PR
number; leave **apply** unchecked for a dry run. The repository variable
`DEPENDENCY_AUTOMERGE=true` is also required for writes. Set it to false in
one repo to stop new automated merges there. Add the `hold` label to opt out
one PR. Existing runs must be cancelled separately.

Only a same-repo, single signed Dependabot npm or pip commit is eligible.
Only forward stable patch/minor versions are supported, including security
updates. Actions, majors, unsupported ranges, unverified commits, new direct
dependencies and non-package files stay manual. A stale base requests a bot
rebase, never an admin merge. Missing, skipped or failing required checks block
the decision; scraper requirements need both non-publishing PLUS and Tesco
tests. Review requests for changes block automation. The frontend also needs
the Netlify preview and an approval on the exact PR revision. By default this
must be a human review. Only the ComPears/compear caller may explicitly set
`approve_frontend: true` to submit that review with its repository token.
The organization must permit Actions approvals and the frontend repository
must enable them. Keep default token permissions read-only. This setting also
allows other workflows with pull-request write access to approve PRs.

The opt-in never approves the workflow update that enables it. It applies only
to the validated npm package changes above. Approval denial leaves the PR
waiting for a human; the permissionless review signal wakes the gate on main.
The gate re-reads reviews, branch state and CI before merging. A dismissed
review on that revision stops automated approval. To revert to human review,
remove the caller input and turn off Actions approvals in the frontend.
Disabling `DEPENDENCY_AUTOMERGE` also stops approval writes.

The privileged workflow never checks out a PR or consumes its artifacts. Only
the trusted automation revision is loaded. Caller workflow and policy SHA must
be updated together. The token is local to the caller; no inherited secrets.
The SHA-locked squash merge returns a revision only on success. A repository
token cannot rely on recursive push events: the frontend dispatches its normal
production build explicitly and the backend verifies Render readiness. The
scraper uses the new dependency on the next scheduled run. The gate never
dispatches publication, seed or data refresh jobs, or edits branch protection.

## Shared workflows and policy generation

Shared CI and one source of dependency policy for the three application repos.
The user selected GitHub-native Dependabot after validating that the proposed
Renovate runtime had an archive dependency security/compatibility conflict. No
Renovate runner, new bot credential, GitHub App, or cross-repo write secret is used.

## Shared checks

- `node-ci.yml`: caller `.nvmrc`, locked install, complete audit, tests and build.
  Frontend preserves SEO verification and `frontend-dist`; backend preserves real
  disposable PostgreSQL, the Render memory guard and HTTP security-header checks.
- `python-ci.yml`: caller's reviewed CA/runtime bootstrap, pip compatibility/audit,
  buffered unittest discovery and catalog validation. Daily/live scraping stays
  in wrangling and does not become a deployment side effect.
- `codeql.yml`: SHA-pinned JavaScript/TypeScript or Python analysis.

Caller workflows pin immutable commits, not `main`. Named local result-gate jobs
retain meaningful required checks and block deployment on failed/skipped shared
checks. Only named browser-side EmailJS configuration is passed to the frontend
build; no Netlify, Render, database or production deployment credentials are shared.

## Dependency updates: configure once

Edit `policy/dependabot.json`, run `npm run render`, and commit the generated
outputs in the same policy PR. Tests detect drift. After that reviewed PR merges:

```sh
npm ci --ignore-scripts
npm run sync:policy                    # read-only comparison with all three repos
npm run sync:policy -- --open-prs       # explicit opt-in; opens config PRs only
```

The write command uses the operator's existing authenticated `gh` account. It
prints that account, checks repository push access, changes only the allowlisted
`.github/dependabot.yml` files, reuses deterministic existing PRs, and refuses to
overwrite a conflicting branch. It does not merge, force-push, modify settings,
store tokens, or deploy. A scheduled read-only workflow reports policy drift.

Dependabot itself runs the package updates automatically; no weekly manual
consolidation script or shared write token is needed. Routine production and dev
minor/patch changes share one package PR per repo, with Actions in a separate
group. Major updates stay separate; the existing deferred MUI major migration is
preserved. Native security updates/alerts remain enabled, with separate security
groups; their timing is not restricted to the routine weekly schedule.

This intentionally does not promise one cross-repo PR: each repo has separate
manifests, lockfiles, runtime pins and deployments. Package and Actions groups
are kept separate so major updates are not silently mixed into routine batches.
The read-only drift report also warns on legacy production/development group
branches among the first 100 open PRs, even if the configuration already matches.
Check the next updater job after merging; a config change does not rewrite
existing bot branches.
GitHub reads a local Dependabot config, so policy changes propagate through the
generated, reviewed config PRs rather than a fictitious inheritance feature.

## Rollout and later shared releases

1. Review/merge this implementation PR first.
2. Publish `v1.0.0` at the exact implementation commit used by callers.
3. Review/merge the three application migration PRs. Any wrangling PR stacked
   on its dependency PR must be retargeted to `main` after that dependency merges.
4. Verify shared CI, security scans, frontend preview and live scraper checks.

Later, change common checks here, publish a reviewed semantic release tag, and
Dependabot proposes the new pinned shared-workflow commits in each caller repo.
This updates the workflow implementation once without silently moving executable
code across all projects. The repositories keep their own Node/Python versions.

Local validation uses Node from `.nvmrc`:

```sh
npm ci --ignore-scripts
npm run check
npm audit
```

No application deployment or branch-protection change is part of this rollout.
To roll back, revert a caller PR or pin a previous shared release; never bypass
audits or weaken TLS verification. The database and existing server services are
unaffected.

### Independent production readiness check

Run `node scripts/uptime.cjs` with Node 24 from a second host. The optional
systemd timer is independent of Actions scheduling and needs no repository or
Render credentials. On an approved Linux monitor with Node at /usr/bin/node,
install the script read-only at /opt/compears-monitor/uptime.cjs and both units
from ops/ under /etc/systemd/system. Run `systemctl daemon-reload` then
`systemctl enable --now compears-uptime.timer`. Check with
`journalctl -u compears-uptime.service`; connect nonzero exits to the host's
existing alerting. Disable with `systemctl disable --now compears-uptime.timer`.
No server installation or notifications are performed by CI.
