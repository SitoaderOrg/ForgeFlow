const { policy, labelCatalog } = require('./factory.cjs');
const { sections } = require('./sections.cjs');
const { links } = require('./delivery.cjs');
const { workType } = require('./labels.cjs');
const conventional = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-zA-Z0-9_.-]+\))?: \S/;
const prefixes = list => list.map(p => `${p}/`).join(', ');

// Read the old v1 policy during rollout without changing its approval hash.
const allowedPrefixes = branches => [...new Set([...branches['allowed-prefixes'], ...(branches['agent-prefixes'] ?? [])])];

function instructions(number, config = policy) {
  const { branches, commits, 'pull-requests': rules } = config.conventions;
  const limits = config.reviewability;
  return [
    'Implement only the approved issue. Do not edit it. Report unrelated discoveries without fixing them. Stop for approval if scope expands.',
    `Keep GitHub's generated branch. For a new branch use one of ${prefixes(allowedPrefixes(branches))} followed by a short slug.`,
    commits.conventional && 'Use Conventional Commits for implementation commits, e.g. docs(app): explain controls.',
    rules['conventional-title'] && 'Use a Conventional Commit PR title.',
    `Follow the PR template. Fill ${config.contracts['pull-requests'].required.map(name => `## ${name}`).join(' and ')}. Summarize what and why in 20+ characters. Report commands, results and unverified checks.`,
    `Include "Closes #${number}". Under ## Acceptance evidence, map each AC ID to a test or observation, or state what is unverified and why.`,
    rules['require-linked-issue'] && 'Verify the closing link.',
    rules['require-acceptance-evidence'] && 'Check every AC has a visible entry.',
    `Coverage target: ${config.quality['coverage-threshold']}%. JS limits: complexity ${config.quality['max-complexity']}, nesting ${config.quality['max-depth']}.`,
    rules['require-review-guide'] && `Include a ## Review guide (20+ characters) naming a changed path, risks and manual check. A summary suffices for one non-renamed app README or docs page within ${limits['preferred-lines']} lines.`,
    `Justify more than ${limits['justification-above']} handwritten lines; over ${limits['approval-above']} needs human approval.`
  ].filter(Boolean).join('\n');
}

function validBranch(name, branches = policy.conventions.branches) {
  // Prefixes are schema-validated slugs. Retain optional worktree owner prefixes.
  return new RegExp(`^(?:[\\w-]+[/-])?(?:${allowedPrefixes(branches).join('|')})[/-][\\w.-]+$`).test(name);
}

async function generated({ github, context, pr, agent }, entry, first) {
  const { commit, committer, parents, sha } = entry;
  if (committer?.login !== 'web-flow' || !commit.verification?.verified) return false;
  if (first && agent && commit.message.trim() === 'Initial plan' && parents.length === 1) {
    const { data } = await github.rest.git.getCommit({ ...context.repo, commit_sha: parents[0].sha });
    return Boolean(data.tree.sha && data.tree.sha === commit.tree.sha);
  }
  const stacked = /^Merge stacked PR #([1-9]\d*): /.exec(commit.message);
  if (!stacked) return false;
  const { data } = await github.rest.pulls.get({ ...context.repo, pull_number: Number(stacked[1]) });
  return data.merged && data.merge_commit_sha === sha && data.base.ref === pr.head.ref &&
    data.merged_by?.type === 'Bot' && data.user?.login === 'github-actions[bot]';
}

async function commitErrors(args) {
  const { github, context, pr } = args;
  const commits = await github.paginate(github.rest.pulls.listCommits, {
    ...context.repo, pull_number: pr.number, per_page: 100
  });
  if (!commits.length || commits.length !== pr.commits || commits.at(-1).sha !== pr.head.sha) {
    throw new Error('Cannot verify all PR commits on this head. Retry or split the PR.');
  }
  const invalid = [];
  for (const entry of commits) {
    if (!conventional.test(entry.commit.message) && !await generated(args, entry, entry === commits[0])) {
      invalid.push(entry.sha.slice(0, 7));
    }
  }
  return invalid.length ? [`Use Conventional Commits for implementation commits: ${invalid.join(', ')}.`] : [];
}

async function preflight(args) {
  const { pr } = args;
  const { branches, commits, 'pull-requests': rules } = policy.conventions;
  const errors = commits.conventional ? await commitErrors(args) : [];
  if (!validBranch(pr.head.ref, branches)) {
    errors.push(`Branch name must use one of ${prefixes(allowedPrefixes(branches))} followed by a short slug.`);
  }
  if (rules['require-linked-issue'] || rules['require-acceptance-evidence']) {
    const contract = await require('./acceptance.cjs').contractFor(args);
    // Evidence cannot be checked without the approved set of criteria.
    if (contract?.error) errors.push(contract.error);
    if (contract?.ids && rules['require-acceptance-evidence']) {
      const evidence = sections(pr.body).field('Acceptance evidence');
      const entries = evidence.matchAll(/^[ \t]*(?:(?:[-*+]|\d+[.)]|\|)[ \t]+)?[*_`]*(AC[1-9]\d*)\b[*_` \t]*[:|\u2013\u2014-][*_` \t|]*\[?(?!tbd\b|n\/a\b|none\b|todo\b)[\p{L}\p{N}]/gimu);
      const mapped = new Set(Array.from(entries, match => match[1].toUpperCase()));
      const missing = contract.ids.filter(id => !mapped.has(id));
      if (missing.length) errors.push(`Map these criteria under ## Acceptance evidence to a test, observation or explicit unverified result: ${missing.join(', ')}.`);
    }
  }
  return { errors, titlePass: !rules['conventional-title'] || conventional.test(pr.title.trim()) };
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

module.exports = { instructions, preflight, validBranch, labelWorkType };
