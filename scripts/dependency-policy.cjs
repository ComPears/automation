const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const policy = require('../policy/dependabot.json');
const root = path.resolve(__dirname, '..');
const marker = '# Generated from ComPears/automation policy/dependabot.json; edit the shared policy, not this file.\n';

function configFor(repo) {
  if (!Object.hasOwn(policy.repositories, repo)) throw new Error('Repository is not allowlisted');
  const project = policy.repositories[repo];
  return {
    version: 2,
    updates: [
      {
        'package-ecosystem': project.ecosystem, directory: '/', schedule: policy.schedule,
        'open-pull-requests-limit': policy.versionPrLimit,
        ...(project.ignore ? { ignore: project.ignore } : {}),
        groups: {
          'routine-dependencies': { 'applies-to': 'version-updates', patterns: ['*'], 'update-types': ['minor', 'patch'] },
          'security-updates': { 'applies-to': 'security-updates', patterns: ['*'] },
        },
      },
      {
        'package-ecosystem': 'github-actions', directory: '/', schedule: policy.actionsSchedule,
        'open-pull-requests-limit': policy.versionPrLimit,
        groups: {
          'routine-actions': { 'applies-to': 'version-updates', patterns: ['*'], 'update-types': ['minor', 'patch'] },
          'security-actions': { 'applies-to': 'security-updates', patterns: ['*'] },
        },
      },
    ],
  };
}
// Dependabot's YAML 1.1 parser treats unquoted clock times as base-60 numbers.
function render(repo) { return marker + YAML.stringify(configFor(repo), { lineWidth: 0, compat: 'yaml-1.1' }); }
if (require.main === module) {
  const mode = process.argv[2];
  if (!['--check', '--write'].includes(mode)) throw new Error('Use --check or --write');
  let drift = false;
  if (mode === '--write') fs.mkdirSync(path.join(root, 'generated'), { recursive: true });
  for (const repo of Object.keys(policy.repositories)) {
    const destinations = [path.join(root, 'generated', `${repo}.yml`)];
    if (repo === 'automation') destinations.push(path.join(root, '.github/dependabot.yml'));
    for (const file of destinations) {
      const expected = render(repo);
      if (mode === '--write') fs.writeFileSync(file, expected);
      else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== expected) {
        console.error(`Generated configuration drift: ${path.relative(root, file)}`); drift = true;
      }
    }
  }
  if (drift) process.exitCode = 1;
}
module.exports = { policy, configFor, render, marker };
