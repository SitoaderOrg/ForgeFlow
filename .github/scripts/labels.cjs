const { execFileSync } = require('node:child_process');
const { policy, types } = require('./factory.cjs');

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

const blue = '1D76DB', green = '0E8A16', red = 'D73A4A', orange = 'D97706', purple = '8250DF';
const descriptions = {
  feat: 'New or improved capability',
  bug: 'Unexpected behavior with reproduction steps',
  docs: 'Documentation-only change',
  refactor: 'Restructure code without changing behavior',
  perf: 'Measurable speed or resource improvement',
  test: 'Add or fix tests',
  build: 'Dependencies or build tooling',
  ci: 'Workflows and automation',
  chore: 'Other maintenance',
  investigation: 'Research or a decision, not implementation',
  question: 'A request for information, not implementation'
};

function catalog() {
  const entries = [
    ...types.map(name => [name, blue, descriptions[name]]),
    [policy.labels.clarification, orange, 'Update the issue body with missing requirements or answers'],
    [policy.labels.planning, orange, 'Resolve a design decision or split the work'],
    [policy.labels.approval, orange, 'Waiting for a maintainer decision'],
    [policy.labels.authorized, green, 'Implementation authorization requested; check the current approval record'],
    ['ui', blue, 'User interface or user experience'],
    ['agentic-workflows', blue, 'Changes to ForgeFlow workflows, scripts or tests'],
    ['dependencies', blue, 'Dependency manifest or lockfile changes'],
    ['docs-changed', blue, 'PR changes Markdown files'],
    ['javascript', blue, 'JavaScript or TypeScript application changes'],
    ['human-review-needed', orange, 'Requires a human review before merging'],
    ...stages.flatMap(({ id, name }) => [
      [passedLabel(id), green, `${name} passed on the current PR revision`],
      [failedLabel(id), red, `${name} failed on the current PR revision`]
    ]),
    [reviewLabels[0], green, 'Copilot reviewed this commit; not a human approval'],
    [reviewLabels[1], orange, 'Copilot review needs attention or has unresolved feedback'],
    [alerts[0], red, 'CodeQL reported findings on this PR'],
    [alerts[1], red, 'Dependency Review reported findings on this PR'],
    [docsExemption, blue, 'Legacy documentation decision; does not bypass the Docs gate'],
    ...repairs.map(name => [name, purple, `Stacked ${name.split('-')[0]} repair handled by the ForgeFlow relay`]),
    [blocked, orange, 'A stacked repair needs human intervention'],
    [superseded, purple, 'The relay closed this stale repair and requested a recheck']
  ];
  return entries.map(([name, color, description]) => ({ name, color, description }));
}

function changes(installed) {
  const current = new Map(installed.map(label => [label.name.toLowerCase(), label]));
  const actions = [];
  for (const label of catalog()) {
    const existing = current.get(label.name);
    if (!existing) actions.push({ action: 'create', ...label });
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
  for (const { action, name, color, description } of plan) {
    console.log(`${action} ${name} #${color} - ${description}`);
    if (apply) gh('label', action, name, '--repo', repo, '--color', color, '--description', description);
  }
  if (apply && changes(read()).length) throw new Error('Label drift remains. Preview changes again.');
}

module.exports = {
  GATES, repairs, repairLabels, canonicalRepair, passedLabel, failedLabel, reviewLabels, blocked, superseded,
  docsExemption, outcomes, securityResults, lateResults, allResults, catalog, changes
};
