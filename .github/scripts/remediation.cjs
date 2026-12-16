// Shared helpers used by the PR gate workflows (via actions/github-script).
//
// Events created with the default GITHUB_TOKEN (labels, pushes, PRs) do NOT trigger
// new workflow runs. `workflow_dispatch` is the exception, so every gate hands work
// to its remediation agent by dispatching the agent workflow directly on the PR
// head branch instead of relying on `labeled` events.

const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const MAX_FINDINGS_LENGTH = 6000;
// Set by the relay on a stacked PR it closed because it conflicted with the parent branch.
// Its agent run does not count against the retry budget, so the fix is regenerated once.
const { canonicalRepair, superseded: SUPERSEDED_LABEL } = require('./labels.cjs');

async function getLabels({ github, context, prNumber }) {
  const { owner, repo } = context.repo;
  const labels = await github.paginate(github.rest.issues.listLabelsOnIssue, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100
  });
  return labels.map((l) => l.name);
}

async function addLabel({ github, context, core, prNumber, label }) {
  const { owner, repo } = context.repo;
  try {
    const current = await getLabels({ github, context, prNumber });
    if (!current.includes(label)) {
      await github.rest.issues.addLabels({ owner, repo, issue_number: prNumber, labels: [label] });
      core.info(`Applied '${label}' label.`);
    }
  } catch (e) {
    core.warning(`Failed to add label '${label}': ${e.message}`);
  }
}

async function removeLabel({ github, context, core, prNumber, label }) {
  const { owner, repo } = context.repo;
  try {
    const current = await getLabels({ github, context, prNumber });
    if (current.includes(label)) {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: prNumber, name: label });
      core.info(`Removed '${label}' label.`);
    }
  } catch (e) {
    core.warning(`Failed to remove label '${label}': ${e.message}`);
  }
}

async function commentOnce({ github, context, prNumber, marker, body, refresh = false }) {
  const { owner, repo } = context.repo;
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100
  });
  const text = `${marker}\n${body}`;
  const previous = refresh
    ? comments.findLast(c => c.user?.login === 'github-actions[bot]' && c.body?.startsWith(`${marker}\n`))
    : comments.find(c => c.body?.includes(marker));
  if (previous) {
    if (refresh && previous.body !== text) {
      await github.rest.issues.updateComment({ owner, repo, comment_id: previous.id, body: text });
    }
    return false;
  }
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body: text
  });
  return true;
}

/**
 * Dispatch a gh-aw remediation workflow on the PR head branch.
 * Skips when a run is already active, when an unmerged stacked remediation PR is
 * still pending, or when the retry budget for this branch is exhausted. Stacked PRs the
 * relay superseded after a merge conflict give their attempt back.
 * @returns {Promise<'dispatched'|'in-progress'|'pending-stacked-pr'|'exhausted'|'disabled'|'error'>}
 */
async function dispatchRemediation({
  github,
  context,
  core,
  prNumber,
  headRef,
  workflow,
  findings = '',
  stackedLabel = '',
  maxAttempts
}) {
  const { owner, repo } = context.repo;
  const { remediation } = require('./factory.cjs').policy;
  if (!remediation.enabled) {
    core.notice('Automated repairs disabled by FACTORY.md; manual changes required.');
    return 'disabled';
  }
  const max = Math.min(maxAttempts ?? Infinity, remediation['max-attempts']);

  try {
    const runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
      owner,
      repo,
      workflow_id: workflow,
      branch: headRef,
      event: 'workflow_dispatch',
      per_page: 100
    });

    if (runs.some((r) => ACTIVE_STATUSES.has(r.status))) {
      core.info(`${workflow} is already running for '${headRef}'. Not dispatching again.`);
      return 'in-progress';
    }

    let superseded = 0;
    if (stackedLabel) {
      const stacked = (
        await github.paginate(github.rest.pulls.list, {
          owner,
          repo,
          state: 'all',
          base: headRef,
          per_page: 100
        })
      ).filter((p) => p.labels.some((l) => canonicalRepair(l.name) === canonicalRepair(stackedLabel)));
      if (stacked.some((p) => p.state === 'open')) {
        core.info(`A stacked '${stackedLabel}' PR is still pending for '${headRef}'.`);
        return 'pending-stacked-pr';
      }
      superseded = stacked.filter((p) => p.labels.some((l) => l.name === SUPERSEDED_LABEL)).length;
    }

    // Cancelled/skipped runs never reached the agent, and superseded stacked PRs were
    // repairs that went stale, so neither consumes the budget.
    const attempts = runs.filter((r) => !['cancelled', 'skipped'].includes(r.conclusion)).length - superseded;
    if (attempts >= max) {
      core.warning(`${workflow} already ran ${attempts} time(s) for '${headRef}' (max ${max}).`);
      await commentOnce({
        github,
        context,
        prNumber,
        marker: `<!-- remediation-exhausted:${workflow} -->`,
        body:
          `### ⚠️ Autonomous remediation budget exhausted\n\n` +
          `\`${workflow}\` has already run ${attempts} time(s) on this branch without clearing the gate. ` +
          `Manual intervention is required. See \`remediation.max-attempts\` in FACTORY.md.`
      });
      return 'exhausted';
    }

    let text = String(findings || '').trim();
    if (text.length > MAX_FINDINGS_LENGTH) {
      text = `${text.slice(0, MAX_FINDINGS_LENGTH)}\n...[truncated]`;
    }

    await github.rest.actions.createWorkflowDispatch({
      owner,
      repo,
      workflow_id: workflow,
      ref: headRef,
      inputs: { pr_number: String(prNumber), findings: text }
    });
    core.info(`🤖 Dispatched ${workflow} on '${headRef}' for PR #${prNumber}.`);
    return 'dispatched';
  } catch (e) {
    core.warning(`Failed to dispatch ${workflow}: ${e.message}`);
    return 'error';
  }
}

// The list endpoint omits changed_files. Check completeness and the head again
// after pagination, then pin the merge to the inspected repair SHA.
async function repairPaths({ github, context }, pr) {
  const params = { ...context.repo, pull_number: pr.number };
  const files = await github.paginate(github.rest.pulls.listFiles, { ...params, per_page: 100 });
  const { data } = await github.rest.pulls.get(params);
  if (!files.length || files.length !== data.changed_files || data.state !== 'open' ||
      data.head.sha !== pr.head.sha || data.base.ref !== pr.base.ref) {
    throw new Error(`Cannot verify the complete current diff of PR #${pr.number}.`);
  }
  return files.flatMap(f => f.previous_filename ? [f.previous_filename, f.filename] : [f.filename]);
}

function withinScope(parentPaths, paths, source) {
  const label = canonicalRepair(source);
  const app = path => /^apps\/[^/]+\//.exec(path)?.[0];
  const docs = path => /\.(md|rst|adoc)$/i.test(path);
  const codeApps = new Set(parentPaths.filter(p => !docs(p)).map(app).filter(Boolean));
  const changed = new Set(parentPaths);
  return paths.every(path => {
    const prefix = app(path);
    if (!prefix) return false;
    if (label === 'docs-remediation') return /\.md$/i.test(path) && (changed.has(path) || codeApps.has(prefix));
    if (label === 'tests-remediation') return codeApps.has(prefix) &&
      /(^|\/)(tests?|spec|__tests__)\/|\.(test|spec)\.|_test\.go$|(^|\/)test_[^/]+\.py$/i.test(path.slice(prefix.length));
    if (label === 'review-remediation') return codeApps.has(prefix);
    return changed.has(path);
  });
}

module.exports = { SUPERSEDED_LABEL, getLabels, addLabel, removeLabel, commentOnce, dispatchRemediation, repairPaths, withinScope };
