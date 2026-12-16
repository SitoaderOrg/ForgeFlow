// Shared helpers for the Check -> Repair -> Recheck loop (used via actions/github-script).
//
// Every gate records its own result as a `gate/<id>` commit status on the commit it checked,
// mirrored by result labels on the PR. The `pr-quality` commit status is derived from
// the gate statuses of the PR head commit by `evaluateVerdict`:
// - pending while a gate is still checking or a remediation agent is still repairing;
// - failure once a gate failed and nothing is repairing it any more;
// - success only when every gate passed on that exact commit. Results carried over from an
//   earlier commit (when a stacked fix for another gate landed) trigger one final re-check of
//   all gates together before the PR is handed to human review.
// The `pr-quality` description carries a revision fingerprint (head SHA + PR metadata +
// factory policy) so the pipeline never re-checks an unchanged revision.

const crypto = require('crypto');
const path = require('path');
const policyRevision = require('./factory.cjs').policy.hash.slice(0, 12);

const STATUS_CONTEXT = 'pr-quality';

const labels = require('./labels.cjs');
const { GATES, passedLabel } = labels;

// Gate repaired by a stacked remediation PR (label) or by its source (agent workflow name or the
// pipeline's lint auto-fix). Late repairs always restart engineering.
const ALL_GATES = '*';
const SECURITY_REPAIRS = ['security-remediation', 'Fix: CodeQL alerts', 'Fix: Dependencies', 'Fix: Secrets'];
const REPAIRED_GATE = {
  ...Object.fromEntries(SECURITY_REPAIRS.map(source => [source, ALL_GATES])),
  'review-remediation': ALL_GATES,
  'Fix: Copilot review comments': ALL_GATES,
  'lint-remediation': 'lint',
  'tests-remediation': 'tests',
  'docs-remediation': 'docs',
  'Lint auto-fix': 'lint',
  'Fix: Lint & format': 'lint',
  'Fix: Tests': 'tests',
  'Fix: Docs': 'docs'
};

const REMEDIATION_LABELS = labels.repairLabels;
// Set by the relay on a stacked PR it could not merge: a human has to resolve it.
const BLOCKED_LABEL = labels.blocked;
// Set by the relay on a stacked PR it closed after a merge conflict (defined with the retry budget).
const { SUPERSEDED_LABEL } = require(path.join(__dirname, 'remediation.cjs'));
// Gates whose result depends on PR metadata, not only on the commit.
const METADATA_GATES = ['metadata', 'docs'];
function outdated(id, status, rev) {
  const [, metadata, policy] = status.revision?.split('.') || [];
  return (status.state === 'success' && policy !== policyRevision) ||
    (METADATA_GATES.includes(id) && metadata && metadata !== rev.split('.')[1]);
}
const RELAY_WORKFLOW = 'relay.yml';
const PIPELINE_WORKFLOW = 'pr-pipeline.yml';
const REVIEW_WORKFLOW = 'review-request.yml';
const CARRIED = /^carried from ([0-9a-f]{7}): /;

const REMEDIATION_WORKFLOWS = [
  'fix-lint.lock.yml',
  'fix-tests.lock.yml',
  'fix-codeql.lock.yml',
  'fix-dependencies.lock.yml',
  'fix-secrets.lock.yml',
  'fix-docs.lock.yml',
  'fix-review-comments.lock.yml'
];

const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const FINAL_STATES = new Set(['success', 'failure', 'error']);

/** Fingerprint of everything the gates evaluate: code and PR metadata. */
function revision(pr) {
  const metadata = crypto
    .createHash('sha256')
    .update([pr.head.ref, pr.title || '', pr.body || ''].join('\u0000'))
    .digest('hex')
    .slice(0, 8);
  return `${pr.head.sha.slice(0, 7)}.${metadata}.${policyRevision}`;
}

function parseRevision(description) {
  const match = /\[rev ([0-9a-f]{7}\.[0-9a-f]{8}(?:\.[0-9a-f]{12})?)\]/.exec(description || '');
  return match ? match[1] : null;
}

/** Latest `pr-quality` status on a commit, with its parsed revision. */
async function getQualityStatus({ github, context, sha }) {
  const { owner, repo } = context.repo;
  const { data } = await github.rest.repos.getCombinedStatusForRef({ owner, repo, ref: sha, per_page: 100 });
  const status = (data.statuses || []).find((s) => s.context === STATUS_CONTEXT);
  if (!status) return null;
  return {
    state: status.state,
    description: status.description,
    targetUrl: status.target_url,
    updatedAt: status.updated_at,
    revision: parseRevision(status.description),
    final: FINAL_STATES.has(status.state)
  };
}

async function setQualityStatus({ github, context, sha, state, summary, rev, targetUrl }) {
  const { owner, repo } = context.repo;
  const suffix = ` [rev ${rev}]`;
  const description = `${summary.slice(0, 140 - suffix.length)}${suffix}`;
  await github.rest.repos.createCommitStatus({
    owner,
    repo,
    sha,
    state,
    context: STATUS_CONTEXT,
    description,
    target_url: targetUrl
  });
}

/**
 * Remediation agent runs on `branch` that have not applied their safe outputs yet.
 * A run counts as finished once its `conclusion` job started: by then its `safe_outputs`
 * job has created the stacked PR / metadata change, and the conclusion job hands off to the relay.
 */
async function pendingRemediationRuns({ github, context, branch, excludeRunId }) {
  const { owner, repo } = context.repo;
  const pending = [];
  for (const workflow of REMEDIATION_WORKFLOWS) {
    let runs = [];
    try {
      runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
        owner,
        repo,
        workflow_id: workflow,
        branch,
        event: 'workflow_dispatch',
        per_page: 50
      });
    } catch (e) {
      if (e.status === 404) continue;
      throw e;
    }
    for (const run of runs.filter((r) => ACTIVE_STATUSES.has(r.status) && r.id !== excludeRunId)) {
      const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
        owner,
        repo,
        run_id: run.id,
        per_page: 100
      });
      const conclusion = jobs.find((j) => j.name === 'conclusion');
      const handedOff = conclusion && ['in_progress', 'completed'].includes(conclusion.status);
      if (!handedOff) pending.push({ workflow, id: run.id, url: run.html_url });
    }
  }
  return pending;
}

// ---------------------------------------------------------------------------
// Per-gate results
// ---------------------------------------------------------------------------

const helpers = () => require(path.join(__dirname, 'remediation.cjs'));
const gateById = (id) => GATES.find((g) => g.id === id);
const gateContext = (id) => `gate/${id}`;
const truncate = (text, max = 140) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
const runUrl = (context) =>
  `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;

const repairSource = source => String(source || '').replace(/\s*\(run \d+\)\s*$/, '').trim();
const isSecurityRepair = source => SECURITY_REPAIRS.includes(repairSource(source));

/** Gates repaired by a remediation label or agent source (`<workflow name> (run <id>)`). */
function repairedGates(source) {
  const gate = REPAIRED_GATE[labels.canonicalRepair(repairSource(source))];
  if (gate === ALL_GATES) return GATES.map((g) => g.id);
  return gate ? [gate] : [];
}

/** The single gate repaired by a label or source; null when none (or every gate). */
function repairedGate(source) {
  const gates = repairedGates(source);
  return gates.length === 1 ? gates[0] : null;
}

/** Latest `gate/<id>` status per gate on a commit (`revision`: PR revision it was recorded for). */
async function getGateStatuses({ github, context, sha }) {
  const { owner, repo } = context.repo;
  const { data } = await github.rest.repos.getCombinedStatusForRef({ owner, repo, ref: sha, per_page: 100 });
  const result = {};
  for (const status of data.statuses || []) {
    const match = /^gate\/([\w-]+)$/.exec(status.context || '');
    if (!match || result[match[1]]) continue;
    const full = status.description || '';
    const carried = CARRIED.exec(full);
    result[match[1]] = {
      state: status.state,
      description: full.replace(/ \[rev [0-9a-f.]+\]$/, ''),
      targetUrl: status.target_url,
      carriedFrom: carried ? carried[1] : null,
      revision: parseRevision(full)
    };
  }
  return result;
}

// GitHub labels live on a PR, not a commit. Never replace its entire label set:
// parallel gates, reviewers and the issue author own other labels.
async function syncLabels({ github, context, core, prNumber, sha, rev, status }, managed, desired) {
  const params = { ...context.repo, issue_number: prNumber };
  try {
    const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: prNumber });
    if (pr.state !== 'open' || pr.head.sha !== sha || (rev && revision(pr) !== rev)) return;
    if (status) {
      const { data } = await github.rest.repos.getCombinedStatusForRef({ ...context.repo, ref: sha, per_page: 100 });
      if (data.statuses.find(s => s.context === status.context)?.id !== status.id) return;
    }
    const current = pr.labels.map(l => l.name);
    for (const name of current.filter(name => managed.includes(name) && name !== desired)) {
      await github.rest.issues.removeLabel({ ...params, name });
    }
    if (desired && !current.includes(desired)) {
      await github.rest.issues.addLabels({ ...params, labels: [desired] });
    }
  } catch (error) {
    const message = `Could not update result labels for PR #${prNumber}: ${error.message}`;
    if (core) core.warning(message);
    else console.warn(message);
  }
}

async function clearResults({ github, context, core, pr }, managed = labels.allResults) {
  if (!pr.labels.some(l => managed.includes(l.name))) return;
  await syncLabels({ github, context, core, prNumber: pr.number, sha: pr.head.sha, rev: revision(pr) }, managed);
}

async function mirrorGate(args, gate, state, applicable = true) {
  const managed = labels.outcomes(gate);
  if (gate === 'acceptance') managed.push(...labels.securityResults);
  if (gateById(gate) && state !== 'success') managed.push(...labels.lateResults);
  const desired = applicable && (state === 'success' ? passedLabel(gate) : state === 'failure' && labels.failedLabel(gate));
  await syncLabels(args, managed, desired);
}

/** Publish authoritative evidence first. Labels are a best-effort view only. */
async function setGateStatus({ github, context, core, prNumber, sha, gate, state, description, targetUrl, rev, applicable }) {
  const { owner, repo } = context.repo;
  const suffix = rev ? ` [rev ${rev}]` : '';
  const { data: status } = await github.rest.repos.createCommitStatus({
    owner,
    repo,
    sha,
    state,
    context: gateContext(gate),
    description: `${truncate(description, 140 - suffix.length)}${suffix}`,
    target_url: targetUrl
  });
  if (!prNumber) return;
  await mirrorGate({ github, context, core, prNumber, sha, rev, status }, gate, state, applicable);
}

/** Record the outcome of a gate job (`job.status`: success, failure or cancelled). */
async function recordGate({ github, context, core, prNumber, sha, gate, result, detail, checkedRevision, applicable = true }) {
  const { name } = gateById(gate);
  const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: prNumber });
  const current = revision({ ...pr, head: { ...pr.head, sha } });
  if (result === 'success' && checkedRevision !== undefined && checkedRevision !== current) {
    result = 'PR revision changed during the check';
    core.setFailed(`${name}: ${result}. Re-run the gate.`);
  }
  const state = result === 'success' ? 'success' : result === 'failure' ? 'failure' : 'error';
  const description = {
    success: applicable ? `${name} passed` : `${name} not applicable`,
    failure: `${name} failed`,
    error: result === 'unverified' ? (detail || `${name} did not produce a verified result.`) :
      `${name} did not finish (${result || 'unknown'})`
  }[state];
  await setGateStatus({ github, context, core, prNumber, sha, gate, state, description, applicable: state !== 'success' || applicable,
    targetUrl: runUrl(context), rev: checkedRevision || current });
  core.info(`gate/${gate} = ${state} on ${sha}`);
  return state;
}

/** Mark every gate as pending on a commit the pipeline is about to check. */
async function startGates({ github, context, core, prNumber, sha }) {
  await syncLabels({ github, context, core, prNumber, sha }, labels.allResults);
  for (const gate of GATES) {
    await setGateStatus({
      github,
      context,
      core,
      sha,
      gate: gate.id,
      state: 'pending',
      description: `${gate.name}: checking`,
      targetUrl: runUrl(context)
    });
  }
}

async function activeRuns({ github, context, workflow, branch, event }) {
  const { owner, repo } = context.repo;
  try {
    const runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
      owner,
      repo,
      workflow_id: workflow,
      ...(branch ? { branch } : {}),
      ...(event ? { event } : {}),
      per_page: 50
    });
    return runs.filter((r) => ACTIVE_STATUSES.has(r.status));
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

/**
 * Repairs still in flight for a branch: agents that have not handed off yet, stacked
 * remediation PRs waiting to be merged, and (with `includeRelays`) relay runs still consolidating them.
 */
async function remediationInProgress({ github, context, branch, excludeRunIds = [], includeRelays = true }) {
  const { owner, repo } = context.repo;
  const exclude = new Set(excludeRunIds.map(Number));
  const work = (await pendingRemediationRuns({ github, context, branch })).filter((r) => !exclude.has(r.id));

  const stacked = (await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', base: branch, per_page: 100 }))
    .filter((p) => p.labels.some((l) => REMEDIATION_LABELS.includes(l.name)))
    .filter((p) => !p.labels.some((l) => l.name === BLOCKED_LABEL));
  for (const pr of stacked) work.push({ workflow: `stacked PR #${pr.number}`, id: pr.number, url: pr.html_url });
  if (!includeRelays) return work;

  const relays = (await activeRuns({ github, context, workflow: RELAY_WORKFLOW }))
    .filter((r) => !exclude.has(r.id) && String(r.display_title || '').endsWith(` ${branch}`));
  for (const run of relays) work.push({ workflow: RELAY_WORKFLOW, id: run.id, url: run.html_url });
  return work;
}

/**
 * Whether a repair that moved the head from `before` to `sha` is validated by one full check of
 * every gate instead of re-checking the `repaired` gates alone. Re-checking only the repaired
 * gates pays off while other gates still fail or other repairs are in flight. Once the last repair
 * lands on top of passing gates, carrying their results over would only start the final all-gates
 * check right after, so it runs straight away. A repair that touches every gate (a Copilot review
 * fix) always gets the full check. A relay still merging has open stacked PRs, so relay runs are
 * not counted as repairs in flight (the relay that pushed `sha` may still be finishing).
 */
async function fullCheckAfterRepair({ github, context, branch, before, sha, repaired = [] }) {
  if (!before || !sha || before === sha || !repaired.length) return false;
  const gates = new Set(repaired);
  if (GATES.every((g) => gates.has(g.id))) return true;
  if ((await remediationInProgress({ github, context, branch, includeRelays: false })).length) return false;
  const previous = await getGateStatuses({ github, context, sha: before });
  return GATES.every((g) => gates.has(g.id) || (previous[g.id] && previous[g.id].state === 'success'));
}

/**
 * Bring the gate statuses of the PR head commit up to date after a repair landed.
 * - `repaired` gates are re-checked alone on the new commit;
 * - other gates keep their result from the commit before the repair (`before`), marked as
 *   carried; gates with no final result anywhere are re-checked too;
 * - Metadata and Docs results recorded for different PR metadata (branch, title or body)
 *   are re-checked, so a metadata repair is never missed even without `repaired`.
 * @returns {Promise<{recheck: string[], carried: string[], kept: string[]}>}
 */
async function recheckGates({ github, context, core, prNumber, branch, before, sha, repaired = [], reason = 'remediation' }) {
  const { owner, repo } = context.repo;
  const current = await getGateStatuses({ github, context, sha });
  const previous = before && before !== sha ? await getGateStatuses({ github, context, sha: before }) : {};
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const rev = revision(pr);
  const plan = { recheck: [], carried: [], kept: [] };

  for (const gate of GATES) {
    const cur = current[gate.id];
    const prev = previous[gate.id];
    if (repaired.includes(gate.id)) {
      plan.recheck.push(gate.id);
    } else if (cur && cur.state !== 'pending') {
      (outdated(gate.id, cur, rev) ? plan.recheck : plan.kept).push(gate.id);
    } else if (cur) {
      const running = await activeRuns({ github, context, workflow: gate.workflow, branch, event: 'workflow_dispatch' });
      (running.length ? plan.kept : plan.recheck).push(gate.id);
    } else if (prev && FINAL_STATES.has(prev.state) && !outdated(gate.id, prev, rev)) {
      const description = prev.carriedFrom ? prev.description : `carried from ${before.slice(0, 7)}: ${prev.description}`;
      await setGateStatus({
        github,
        context,
        core,
        sha,
        gate: gate.id,
        state: prev.state,
        description,
        targetUrl: prev.targetUrl,
        rev: prev.revision
      });
      plan.carried.push(gate.id);
    } else {
      plan.recheck.push(gate.id);
    }
  }

  if (pr.head.sha === sha && (plan.recheck.length || plan.carried.length)) {
    const invalid = [...plan.carried, ...plan.recheck].flatMap(labels.outcomes);
    await clearResults({ github, context, core, pr }, [...invalid, ...labels.lateResults]);
  }
  for (const id of plan.recheck) {
    const gate = gateById(id);
    await setGateStatus({
      github,
      context,
      core,
      sha,
      gate: id,
      state: 'pending',
      description: `${gate.name}: re-checking after ${reason}`,
      targetUrl: runUrl(context)
    });
    await github.rest.actions.createWorkflowDispatch({
      owner,
      repo,
      workflow_id: gate.workflow,
      ref: branch,
      inputs: { pr_number: String(prNumber) }
    });
    core.info(`🔁 Re-checking the ${gate.name} gate (${gate.workflow}) on ${sha.slice(0, 7)}.`);
  }
  return plan;
}

function gateBlocker({ id, name, workflow }, status, rev, prNumber) {
  const run = `[Gate run](${status.targetUrl})`;
  const retry = `\`gh workflow run ${workflow} --ref "$(gh pr view ${prNumber} --json headRefName --jq .headRefName)" -f pr_number=${prNumber}\``;
  if (status.state === 'success') {
    const [, metadata, policy] = status.revision?.split('.') || [];
    const changes = [];
    if (metadata && METADATA_GATES.includes(id) && metadata !== rev.split('.')[1]) changes.push('The PR title, description or branch changed after that check.');
    if (policy !== policyRevision) changes.push(policy ? 'The factory policy has changed.' : 'That pass has no recorded policy version.');
    const why = changes.join(' ');
    return `- **${name} — recheck needed.** The previous check passed. ${why} No code edit is needed to recheck. ${run} · ${retry}`;
  }
  if (status.state === 'error') {
    const next = id === 'docs' ? 'A docs fix needs a verified finding. Rerun the Docs gate; if this repeats, ask a factory maintainer to inspect the assessment.' :
      'Inspect the failed step, then rerun this gate.';
    return `- **${name} — unverified.** ${status.description} ${next} ${run} · ${retry}`;
  }
  const next = {
    metadata: 'Check the approved issue link and PR size in the run summary.',
    build: 'Fix the build error shown in the run.',
    lint: 'Correct the reported lint violations.',
    tests: 'Inspect the failed assertions or coverage result.',
    docs: 'Check the cited guide against the changed behavior and correct the documented mismatch.'
  }[id];
  return `- **${name} — failed.** ${next} ${run}`;
}

/**
 * Derive the `pr-quality` verdict for the PR head commit from its gate statuses.
 * `reported` ({ sha, results: { gate: job result } }) first marks gates that finished
 * without recording a result as errored. `announce` posts a comment on a final failure.
 */
async function evaluateVerdict({ github, context, core, prNumber, reported, excludeRunIds = [], announce = true }) {
  const { owner, repo } = context.repo;
  const targetUrl = runUrl(context);
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  if (pr.state !== 'open') return { state: 'closed', summary: `PR is ${pr.state}` };

  if (reported && reported.sha) {
    const statuses = await getGateStatuses({ github, context, sha: reported.sha });
    for (const [gate, result] of Object.entries(reported.results || {})) {
      const status = statuses[gate];
      if (status && status.state !== 'pending') continue;
      await setGateStatus({
        github,
        context,
        core,
        prNumber,
        sha: reported.sha,
        gate,
        state: 'error',
        description: `${gateById(gate).name} did not report a result (${result || 'not run'})`,
        targetUrl
      });
    }
  }

  const sha = pr.head.sha;
  const rev = revision(pr);
  const statuses = await getGateStatuses({ github, context, sha });
  const names = (predicate) => GATES.filter((g) => predicate(statuses[g.id], g.id)).map((g) => g.name);
  const waiting = names((s) => !s || s.state === 'pending');
  const failed = names((s, id) => s && (s.state === 'failure' || s.state === 'error' ||
    (s.state === 'success' && outdated(id, s, rev))));
  // Passed on an earlier title, body or policy: re-check instead of failing.
  const stale = GATES.filter(({ id }) => statuses[id]?.state === 'success' && outdated(id, statuses[id], rev));
  const carried = names((s) => s && s.state === 'success' && s.carriedFrom);
  const invalid = GATES.filter(({ id }) => {
    const s = statuses[id];
    return !s || s.carriedFrom || outdated(id, s, rev) || ['pending', 'error'].includes(s.state);
  }).flatMap(({ id }) => labels.outcomes(id));
  if (waiting.length || failed.length || carried.length) invalid.push(...labels.lateResults);
  await clearResults({ github, context, core, pr }, invalid);

  let state;
  let summary;
  let repairing = [];
  if (waiting.length) {
    state = 'pending';
    summary = `Checking: ${waiting.join(', ')}${failed.length ? `; failed: ${failed.join(', ')}` : ''}`;
  } else if (stale.length && stale.length === failed.length) {
    await recheckGates({ github, context, core, prNumber, branch: pr.head.ref, before: sha, sha, reason: 'a PR or policy change' });
    state = 'pending';
    summary = `Re-checking after a PR or policy change: ${stale.map((g) => g.name).join(', ')}`;
  } else if (failed.length) {
    repairing = await remediationInProgress({ github, context, branch: pr.head.ref, excludeRunIds: [context.runId, ...excludeRunIds] });
    state = repairing.length ? 'pending' : 'failure';
    summary = repairing.length ? `Repairing: ${failed.join(', ')}` :
      [['Failed', names(s => s?.state === 'failure')], ['Unverified', names(s => s?.state === 'error')], ['Recheck', stale.map(g => g.name)]]
        .filter(([, gates]) => gates.length).map(([label, gates]) => `${label}: ${gates.join(', ')}`).join('; ');
  } else if (carried.length) {
    state = 'pending';
    summary = 'Final check: re-running all gates together after the repairs';
    const running = await activeRuns({ github, context, workflow: PIPELINE_WORKFLOW, branch: pr.head.ref });
    if (!running.length) {
      await github.rest.actions.createWorkflowDispatch({
        owner,
        repo,
        workflow_id: PIPELINE_WORKFLOW,
        ref: pr.head.ref,
        inputs: { pr_number: String(prNumber), force: 'true' }
      });
      core.info(`Gates ${carried.join(', ')} were carried over from earlier commits; dispatched a final full check.`);
    }
  } else if (pr.mergeable === false) {
    return failBaseConflict({ github, context, core, pr, rev, targetUrl });
  } else {
    // e.g. the review-comments fixer addressing a Copilot review on this commit.
    repairing = await remediationInProgress({ github, context, branch: pr.head.ref, excludeRunIds: [context.runId, ...excludeRunIds] });
    state = repairing.length ? 'pending' : 'success';
    summary = repairing.length ? `All gates passed; waiting for: ${repairing.map((r) => r.workflow).join(', ')}` : 'All gates passed';
  }

  await setQualityStatus({ github, context, sha, state, summary, rev, targetUrl });
  core.info(`pr-quality = ${state}: ${summary} [rev ${rev}]`);
  const delivery = require('./delivery.cjs');
  await delivery.engineering({ github, context, core, pr }, state, summary);

  if (state === 'success' && !pr.draft) {
    const ref = (context.payload.repository && context.payload.repository.default_branch) || 'main';
    try {
      await github.rest.actions.createWorkflowDispatch({ owner, repo, workflow_id: REVIEW_WORKFLOW, ref, inputs: { pr_number: String(prNumber) } });
    } catch (e) {
      const acceptance = require('./acceptance.cjs');
      await acceptance.status({ github, context, core, pr }, 'error', acceptance.HANDOFF);
      await delivery.engineering({ github, context, core, pr }, 'pending', acceptance.HANDOFF);
      core.setFailed(`Could not dispatch ${REVIEW_WORKFLOW}: ${e.message}`);
    }
  } else if (state === 'failure' && announce) {
    const blockers = GATES.filter(g => failed.includes(g.name)).map(g => gateBlocker(g, statuses[g.id], rev, prNumber));
    await helpers().commentOnce({
      github,
      context,
      prNumber,
      marker: `<!-- pr-quality-failed:${rev} -->`,
      refresh: true,
      body: [
        `### Engineering checks blocked on \`${sha.slice(0, 7)}\``,
        '',
        ...blockers,
        '',
        'No automatic repair is currently in progress.'
      ].join('\n')
    });
  }
  return { state, summary, rev, waiting, failed, carried, repairing };
}

/**
 * Watchdog: re-evaluate PRs whose `pr-quality` has been pending for `staleMinutes` while no
 * pipeline or relay runs for them, e.g. when an agent failed before handing off to the relay
 * or a gate run was lost. Stuck gates are re-checked; finished repairs get a final verdict.
 */
async function sweepStalled({ github, context, core, staleMinutes = 30, now = Date.now() }) {
  const { owner, repo } = context.repo;
  const pulls = await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });
  const swept = [];
  for (const pr of pulls) {
    if (pr.labels.some((l) => REMEDIATION_LABELS.includes(l.name))) continue;
    if (pr.head.repo && pr.head.repo.full_name !== `${owner}/${repo}`) continue;
    const status = await getQualityStatus({ github, context, sha: pr.head.sha });
    if (!status || status.state !== 'pending') continue;
    if (status.updatedAt && now - Date.parse(status.updatedAt) < staleMinutes * 60000) continue;
    const branch = pr.head.ref;
    const pipelines = await activeRuns({ github, context, workflow: PIPELINE_WORKFLOW, branch });
    const relays = (await activeRuns({ github, context, workflow: RELAY_WORKFLOW })).filter((r) =>
      String(r.display_title || '').endsWith(` ${branch}`)
    );
    if (pipelines.length || relays.length) continue;
    try {
      core.info(`PR #${pr.number}: pr-quality pending since ${status.updatedAt || 'unknown'}; re-evaluating.`);
      const plan = await recheckGates({ github, context, core, prNumber: pr.number, branch, sha: pr.head.sha, reason: 'watchdog' });
      const verdict = await evaluateVerdict({ github, context, core, prNumber: pr.number });
      swept.push({ number: pr.number, recheck: plan.recheck, state: verdict.state, summary: verdict.summary });
    } catch (e) {
      core.warning(`PR #${pr.number}: watchdog could not re-evaluate: ${e.message}`);
    }
  }
  return swept;
}

// ---------------------------------------------------------------------------
// Repair commits (stacked PRs merged by the relay with the GitHub App token)
// ---------------------------------------------------------------------------

const RECHECK_TRAILER = 'Recheck-Gates';
const RECHECK_TRAILER_RE = new RegExp(`^${RECHECK_TRAILER}:[ \\t]*(.*)$`, 'm');

/** Commit message trailer naming the gates a relay merge repaired. */
function recheckTrailer(gates) {
  const ids = [...new Set(gates)].filter((id) => gateById(id));
  return `${RECHECK_TRAILER}: ${ids.join(', ')}`;
}

/** Gates named by a commit's `Recheck-Gates` trailer, or null when it is not a relay merge. */
function parseRecheckTrailer(message) {
  const match = RECHECK_TRAILER_RE.exec(message || '');
  if (!match) return null;
  const ids = match[1].split(',').map(id => id.trim());
  // Older relay commits named only Security. They must also restart engineering.
  return ids.includes('security') ? GATES.map(g => g.id) : ids.filter(id => gateById(id));
}

/**
 * Classify a `synchronize` push. When every pushed commit is a relay merge, return the gates to
 * re-check and the commit whose gate results carry over; otherwise null (full check).
 * Earlier relay merges whose own pipeline run never recorded every gate (e.g. it was replaced
 * by this push) are folded in, so their repairs are re-checked too. When no gate was ever
 * checked before the merges (the lint auto-fix stacked PR is proposed before the gates run),
 * there is nothing to carry over: null, so the push gets the full check.
 */
async function repairPush({ github, context, before, after, limit = 20 }) {
  const { owner, repo } = context.repo;
  if (!before || !after || /^0+$/.test(before)) return null;
  let compare;
  try {
    ({ data: compare } = await github.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${before}...${after}` }));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
  if (compare.status !== 'ahead' || !(compare.commits || []).length) return null;
  const gates = new Set();
  for (const commit of compare.commits) {
    const repaired = parseRecheckTrailer(commit.commit && commit.commit.message);
    if (!repaired) return null;
    repaired.forEach((id) => gates.add(id));
  }

  let base = before;
  let statuses = await getGateStatuses({ github, context, sha: base });
  for (let i = 0; i < limit && !GATES.every((g) => statuses[g.id]); i++) {
    const { data: commit } = await github.rest.repos.getCommit({ owner, repo, ref: base });
    const repaired = parseRecheckTrailer(commit.commit && commit.commit.message);
    if (!repaired || !(commit.parents || []).length) break;
    repaired.forEach((id) => gates.add(id));
    base = commit.parents[0].sha;
    statuses = await getGateStatuses({ github, context, sha: base });
  }
  if (!GATES.some((g) => statuses[g.id])) return null;
  return { before: base, gates: GATES.map((g) => g.id).filter((id) => gates.has(id)) };
}

// ---------------------------------------------------------------------------
// Merge conflicts
// ---------------------------------------------------------------------------

/**
 * Whether a PR still merges into its base: 'clean', 'conflict' or 'unknown'. GitHub computes
 * `mergeable` in the background after either branch moves (null meanwhile), so with `sleep`
 * the PR is polled up to `attempts` times.
 */
async function mergeability({ github, context, prNumber, sleep, attempts = 5, delayMs = 3000 }) {
  const { owner, repo } = context.repo;
  for (let i = 1; ; i++) {
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
    if (pr.mergeable === false) return { pr, state: 'conflict' };
    if (pr.mergeable !== null) return { pr, state: 'clean' };
    if (!sleep || i >= attempts) return { pr, state: 'unknown' };
    await sleep(delayMs);
  }
}

// The commit a stacked remediation PR was built on. The lint auto-fix records it in the PR body;
// gh-aw stamps its PRs with the agent run, whose `head_sha` is the commit it was dispatched on.
const STACKED_BASE_MARKER = /<!-- remediation-base: ([0-9a-f]{40}) -->/;
const GH_AW_RUN_MARKER = /<!-- gh-aw-agentic-workflow:[^>]*\bid: (\d+)/;
const stackedBaseMarker = (sha) => `<!-- remediation-base: ${sha} -->`;

/**
 * Whether the commit a stacked PR was built on is still in the parent branch's history:
 * 'intact', 'rebased' (the author rebased or force-pushed: merging it could bring back
 * commits the author removed) or 'unknown' (no recorded base).
 */
async function stackedBase({ github, context, pr, head }) {
  const { owner, repo } = context.repo;
  let base = (STACKED_BASE_MARKER.exec(pr.body || '') || [])[1];
  const runId = !base && (GH_AW_RUN_MARKER.exec(pr.body || '') || [])[1];
  if (runId) {
    try {
      ({
        data: { head_sha: base }
      } = await github.rest.actions.getWorkflowRun({ owner, repo, run_id: Number(runId) }));
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  if (!base) return { state: 'unknown', base: null };
  const { data } = await github.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${base}...${head}` });
  return { state: ['identical', 'ahead'].includes(data.status) ? 'intact' : 'rebased', base };
}

/**
 * Fail `pr-quality` for a PR that conflicts with its base branch. Resolving it means deciding
 * how this change combines with what landed on the base, so it is left to the author: no gate
 * or agent runs on a commit that cannot be merged anyway.
 */
async function failBaseConflict({ github, context, core, pr, rev = revision(pr), targetUrl = runUrl(context) }) {
  const base = pr.base.ref;
  const summary = `Merge conflict with ${base}: merge ${base} into the branch and push`;
  await setQualityStatus({ github, context, sha: pr.head.sha, state: 'failure', summary, rev, targetUrl });
  await clearResults({ github, context, core, pr });
  await helpers().commentOnce({
    github,
    context,
    prNumber: pr.number,
    marker: `<!-- base-conflict:${pr.head.sha} -->`,
    body: [
      `### ⚔️ Merge conflict with \`${base}\``,
      '',
      `This branch no longer merges cleanly into \`${base}\`, so the quality gates and remediation agents ` +
        'stop here. Conflict resolutions decide how this change combines with what landed on ' +
        `\`${base}\`, so they are left to you:`,
      '',
      '```bash',
      'git fetch origin',
      `git merge origin/${base}   # resolve the conflicts, then commit`,
      'git push',
      '```',
      '',
      'The push re-runs every gate.'
    ].join('\n')
  });
  core.notice(`PR #${pr.number} conflicts with ${base}: pr-quality = failure.`);
  return { state: 'failure', summary, rev, waiting: [], failed: [], carried: [], repairing: [], conflict: true };
}

/** A `pr-quality` status set by `failBaseConflict` (not a verdict on the code itself). */
const isBaseConflict = (status) => Boolean(status) && status.state === 'failure' && /^Merge conflict with /.test(status.description || '');

module.exports = {
  STATUS_CONTEXT,
  REMEDIATION_WORKFLOWS,
  REMEDIATION_LABELS,
  BLOCKED_LABEL,
  SUPERSEDED_LABEL,
  METADATA_GATES,
  GATES,
  revision,
  parseRevision,
  getQualityStatus,
  setQualityStatus,
  pendingRemediationRuns,
  repairedGate,
  isSecurityRepair,
  repairedGates,
  passedLabel,
  syncLabels,
  clearResults,
  mirrorGate,
  getGateStatuses,
  setGateStatus,
  recordGate,
  startGates,
  remediationInProgress,
  fullCheckAfterRepair,
  recheckGates,
  evaluateVerdict,
  sweepStalled,
  recheckTrailer,
  parseRecheckTrailer,
  repairPush,
  mergeability,
  stackedBase,
  stackedBaseMarker,
  failBaseConflict,
  isBaseConflict
};
