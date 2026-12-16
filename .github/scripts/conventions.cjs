const { policy, labelCatalog } = require('./factory.cjs');
const { links } = require('./delivery.cjs');
const { workType } = require('./labels.cjs');
const conventional = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-zA-Z0-9_.-]+\))?: \S/;

function instructions(number, config = policy) {
  const limits = config.reviewability;
  return [
    'Implement only the approved issue. Do not edit it. Report unrelated discoveries without fixing them. Stop for approval if scope expands.',
    `Include "Closes #${number}" in the PR description. Follow the PR template: summarize what changed and why, map each AC ID to a test or observation, and report commands, results and anything unverified.`,
    'Prefer a Conventional Commit PR title, e.g. docs(app): explain controls.',
    `Coverage target: ${config.quality['coverage-threshold']}%. JS limits: complexity ${config.quality['max-complexity']}, nesting ${config.quality['max-depth']}.`,
    `Aim for ${limits['preferred-lines']} handwritten lines or fewer. Above ${limits['justification-above']} explain under ## Size justification why it cannot be split; over ${limits['approval-above']} needs human approval.`
  ].join('\n');
}

// The only metadata rule the gate enforces: agent and approved work links its current approved issue.
async function preflight(args) {
  const contract = await require('./acceptance.cjs').contractFor(args);
  return { errors: contract?.error ? [contract.error] : [] };
}

// Descriptive only: give a PR the work type of the issue it closes, else of its title.
// Never replaces a type someone already chose.
async function labelWorkType({ github, context, core, pr }) {
  try {
    const kinds = Object.keys(policy.contracts.issues.types);
    const names = list => list.map(l => l.name.toLowerCase());
    const present = names(pr.labels);
    const { local } = await links({ github, context, pr });
    let inherited = [];
    if (local.length === 1) {
      const { data: issue } = await github.rest.issues.get({ ...context.repo, issue_number: local[0].number });
      inherited = names(issue.labels);
    }
    const issueTypes = inherited.filter(name => kinds.includes(name));
    const titleType = workType(conventional.exec(pr.title.trim())?.[1]);
    const type = issueTypes.length === 1 ? issueTypes[0] : kinds.includes(titleType) ? titleType : null;
    const areas = labelCatalog.areas.map(({ name }) => name).filter(name => inherited.includes(name));
    const add = [!present.some(name => kinds.includes(name)) && type, ...areas]
      .filter(name => name && !present.includes(name));
    if (add.length) await github.rest.issues.addLabels({ ...context.repo, issue_number: pr.number, labels: add });
  } catch (error) {
    core.warning(`Could not label the work type of PR #${pr.number}: ${error.message}`);
  }
}

module.exports = { instructions, preflight, labelWorkType };
