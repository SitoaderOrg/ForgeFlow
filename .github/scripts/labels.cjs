const { execFileSync } = require('node:child_process');
const { policy, types, labelCatalog } = require('./factory.cjs');

const GATES = [
  { id: 'metadata', name: 'Metadata', workflow: 'gate-metadata.yml' },
  { id: 'lint', name: 'Lint', workflow: 'gate-lint.yml' },
  { id: 'build', name: 'Build', workflow: 'gate-build.yml' },
  { id: 'tests', name: 'Tests', workflow: 'gate-tests.yml' },
  { id: 'docs', name: 'Docs', workflow: 'gate-docs.yml' }
];
const stages = [...GATES, { id: 'acceptance', name: 'Acceptance' }, { id: 'security', name: 'Security' }];
const repairs = ['lint', 'tests', 'security', 'docs', 'review'].map(id => `${id}-remediation`);
// Older branches still dispatch their original compiled fixers.
const legacyRepairs = new Map([['test-remediation', 'tests-remediation'], ['doc-remediation', 'docs-remediation']]);
const repairLabels = [...repairs, ...legacyRepairs.keys()];
const canonicalRepair = name => legacyRepairs.get(name) ?? name;
const passedLabel = id => `${id}-passed`;
const failedLabel = id => `${id}-failed`;
const reviewLabels = ['review-completed', 'review-action-required'];
const alerts = ['codeql-alert', 'dependency-alert'];
const blocked = 'remediation-blocked';
const superseded = 'remediation-superseded';
const docsExemption = 'docs-not-required';
const legacyFailures = { metadata: 'needs-metadata', tests: 'test-required', docs: 'docs-required' };
const outcomes = id => [passedLabel(id), failedLabel(id), legacyFailures[id]].filter(Boolean);
const securityResults = outcomes('security');
const lateResults = [...reviewLabels, ...outcomes('acceptance'), ...securityResults, ...alerts];
const allResults = [...GATES.flatMap(gate => outcomes(gate.id)), ...lateResults];

// Definitions live in factory/labels.yml; lifecycle names come from the policy.
function catalog() {
  const { lifecycle, ...groups } = labelCatalog;
  const entries = [
    ...Object.entries(lifecycle).map(([role, entry]) => ({ name: policy.labels[role], ...entry })),
    ...Object.values(groups).flat()
  ];
  return entries.map(({ name, color, description, 'renamed-from': renamedFrom = [] }) =>
    ({ name, color: color.toUpperCase(), description, renamedFrom }));
}

// The work-type label for a Conventional Commit type, if any.
const workType = commit => labelCatalog.types.find(t => (t.commit ?? t.name) === commit && types.includes(t.name))?.name;

function changes(installed) {
  const current = new Map(installed.map(label => [label.name.toLowerCase(), label]));
  const actions = [];
  for (const { renamedFrom, ...label } of catalog()) {
    const existing = current.get(label.name);
    const previous = !existing && renamedFrom.map(name => current.get(name.toLowerCase())).find(Boolean);
    if (previous) actions.push({ action: 'rename', from: previous.name, ...label });
    else if (!existing) actions.push({ action: 'create', ...label });
    else if (existing.color.toUpperCase() !== label.color || existing.description !== label.description) {
      actions.push({ action: 'edit', ...label });
    }
  }
  return actions;
}

if (require.main === module) {
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const repo = gh('repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner').trim();
  const read = () => JSON.parse(gh('api', `repos/${repo}/labels?per_page=100`, '--paginate', '--slurp')).flat();
  const plan = changes(read());
  const apply = process.argv.length === 3 && process.argv[2] === '--apply';
  console.log(`${repo}: ${apply ? 'synchronizing' : 'preview only'}, ${plan.length} label changes`);
  for (const { action, from, name, color, description } of plan) {
    console.log(`${action} ${from ? `${from} -> ` : ''}${name} #${color} - ${description}`);
    const target = action === 'rename' ? ['edit', from, '--name', name] : [action, name];
    if (apply) gh('label', ...target, '--repo', repo, '--color', color, '--description', description);
  }
  if (apply && changes(read()).length) throw new Error('Label drift remains. Preview changes again.');
}

module.exports = {
  GATES, repairs, repairLabels, canonicalRepair, passedLabel, failedLabel, reviewLabels, blocked, superseded,
  docsExemption, outcomes, securityResults, lateResults, allResults, catalog, changes, workType
};
