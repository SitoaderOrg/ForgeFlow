const { approvalFor, blockers, criteria, eligibility, isAgentPR, isReady } = require('./contract.cjs');
const quality = require('./pr-quality.cjs');
const review = require('./review.cjs');
const delivery = require('./delivery.cjs');
const { policy } = require('./factory.cjs');

const STATUS = 'gate/acceptance';
const WORKFLOW = 'gate-acceptance.lock.yml';
const CORRECTION = '<!-- forgeflow:acceptance-correction -->';
const WAITING = 'Waiting for Copilot review';
const RETRY = 'Acceptance interrupted; watchdog will retry once.';
const REVIEW_FAILED = 'Copilot review unavailable. Check review settings and re-run Review: request.';
const NO_CONTRACT = 'No ForgeFlow implementation contract linked';
const HANDOFF = 'Review dispatch failed. Watchdog will retry once.';
const RESUMING = 'Retrying review handoff';

// A commit status outlives edits to the issue, its relationships and the PR.
const binding = ({ issue, hash }) => `[#${issue.number} ${hash.slice(0, 16)}]`;

async function status({ github, context, pr, issue, hash, core }, state, description) {
  await github.rest.repos.createCommitStatus({
    ...context.repo, sha: pr.head.sha, context: STATUS, state, description,
    target_url: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`
  });
  if (issue) {
    const next = state === 'success' ? 'Maintainer: check the evidence and outstanding review threads, approve and merge.' :
      state === 'failure' ? 'Inspect the failed rows on the PR. Correct only those failures; no scope expansion.' :
        state === 'pending' || description === RETRY ? 'No action while verification is running.' :
          `Maintainer: resolve the reported condition, then run \`gh workflow run review-request.yml -f pr_number=${pr.number} -f retry_acceptance=true\`.`;
    await delivery.update({ github, context, core, pr, issue, hash }, `Acceptance: ${description.split(' [#')[0]}`, next);
  }
}

async function loadPR({ github, context, prNumber, headSha, inspect = false }) {
  const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: prNumber });
  if (pr.state !== 'open' || (!inspect && pr.draft) || pr.base.ref !== context.payload.repository.default_branch ||
      pr.head.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}` || pr.head.sha !== headSha) return;
  const { data } = await github.rest.repos.getCombinedStatusForRef({ ...context.repo, ref: headSha, per_page: 100 });
  const engineering = data.statuses.find(s => s.context === quality.STATUS_CONTEXT);
  const frameworkOnly = engineering?.description?.startsWith('Application gates not applicable:');
  const revisionChanged = engineering?.state === 'success' && !frameworkOnly &&
    !engineering.description?.endsWith(`[rev ${quality.revision(pr)}]`);
  if (!inspect && (engineering?.state !== 'success' || frameworkOnly || revisionChanged)) return;
  return { pr, current: data.statuses.find(s => s.context === STATUS), revisionChanged, checkedAt: engineering?.updated_at };
}

// Use GitHub's actual closing relationships, not arbitrary references in a PR description.
async function contractFor({ github, context, pr, agent }) {
  const { local, truncated } = await delivery.links({ github, context, pr });
  const approved = [];
  for (const { number } of local) {
    const { data: issue } = await github.rest.issues.get({ ...context.repo, issue_number: number });
    const hash = await approvalFor({ github, context, issue });
    if (hash || isReady(issue)) approved.push({ issue, hash });
  }
  if (truncated || approved.length > 1) return { error: 'Link only one approved implementation issue per PR.' };
  if (!approved.length) {
    return (agent ?? await isAgentPR({ github, context, pr })) ? { error: 'Link the approved issue using Closes #N and recheck.' } : null;
  }
  const { issue, hash } = approved[0];
  const ids = criteria(issue.body);
  if (issue.state !== 'open' || !isReady(issue) || blockers(issue).length || !ids.length) {
    return { issue, error: `Review issue #${issue.number}, resolve blockers and reapply ${policy.labels.authorized} before rechecking.` };
  }
  const live = await eligibility({ github, context, issue });
  if (hash !== live.hash || live.waiting.length) {
    return { issue, error: `Issue #${issue.number} or prerequisites changed. Check delivery and approval.` };
  }
  return { issue, hash, ids };
}

async function checkedContract(args) {
  try {
    return await contractFor(args);
  } catch (error) {
    await status(args, 'error', 'Unable to verify approval or prerequisites. Inspect the gate run.');
    throw error;
  }
}

async function reconcile({ github, context, core, prNumber, headSha, issue }) {
  const live = await loadPR({ github, context, prNumber, headSha, inspect: true });
  if (!live || live.current?.state !== 'success') return;
  const args = { github, context, core, pr: live.pr };
  const contract = await checkedContract(args);
  const matches = contract ? !contract.error && live.current.description.endsWith(binding(contract)) :
    live.current.description === NO_CONTRACT;
  if (!matches || live.revisionChanged) {
    await status({ ...args, issue: contract?.issue || issue }, 'error',
      contract?.error || 'Approval, closing link or PR changed. Review the contract and recheck the pipeline.');
  }
}

// Called by the existing base-branch labeler. Never check out or run PR code here.
async function framework({ github, context, core }) {
  const event = context.payload.pull_request;
  const params = { ...context.repo, pull_number: event.number };
  const files = await github.paginate(github.rest.pulls.listFiles, { ...params, per_page: 100 });
  const { data: pr } = await github.rest.pulls.get(params);
  if (pr.state !== 'open' || pr.head.sha !== event.head.sha || pr.base.ref !== context.payload.repository.default_branch) return;
  if (!files.length || pr.changed_files !== files.length) throw new Error('Cannot confirm framework-only diff.');
  const args = { github, context, core, pr };
  try {
    await require('./reviewability.cjs').checkPolicyChange({ ...args, files });
  } catch (error) {
    await status(args, 'error', 'Check FACTORY.md and obtain independent human review. Re-run the scope check.');
    throw error;
  }
  if (files.some(f => [f.filename, f.previous_filename].some(name => name?.startsWith('apps/')))) return;
  const contract = await checkedContract(args);
  if (contract) {
    return status(args, 'error',
      'Implementation PR without app changes. Verify scope and run the full PR Pipeline manually.');
  }
  await quality.setQualityStatus({
    github, context, sha: pr.head.sha, state: 'success', rev: quality.revision(pr),
    summary: 'Application gates not applicable: framework-only diff', targetUrl: pr.html_url
  });
  await status(args, 'success', NO_CONTRACT);
}

async function schedule({ github, context, core, prNumber, headSha, retry = false, waitingOnly = false, reviewFailed = false }) {
  const live = await loadPR({ github, context, prNumber, headSha });
  if (!live) return;
  const { pr, current } = live;
  const args = { github, context, core, pr };
  const stale = current?.state === 'pending' && Date.now() - Date.parse(current.updated_at) > 60 * 60 * 1000;
  const missing = !current && Date.now() - Date.parse(live.checkedAt) > 60 * 60 * 1000;
  const handoff = waitingOnly && (current?.description === HANDOFF || missing || (stale && current.description === RESUMING));
  const interrupted = stale && current.description?.startsWith('Verifying issue #');
  const recover = waitingOnly && (current?.description === RETRY || interrupted);
  if (waitingOnly && !handoff && !recover && ![WAITING, REVIEW_FAILED].includes(current?.description)) return;
  if (!waitingOnly && current && ![WAITING, RESUMING, HANDOFF].includes(current.description) && !retry) return;
  const contract = await checkedContract(args);
  if (!contract) return status(args, 'success', NO_CONTRACT);
  args.issue = contract.issue;
  args.hash = contract.hash;
  if (contract.error) return status(args, 'error', contract.error);
  if (handoff) {
    if (current?.description === RESUMING) return status(args, 'error', REVIEW_FAILED);
    await status(args, 'pending', RESUMING);
    try {
      await github.rest.actions.createWorkflowDispatch({
        ...context.repo, workflow_id: 'review-request.yml', ref: pr.base.ref, inputs: { pr_number: String(prNumber) }
      });
    } catch (error) {
      await status(args, 'error', REVIEW_FAILED);
      throw error;
    }
    return;
  }
  const { request } = await review.copilotReviewRequest({ github, context, prNumber });
  const { data: requested } = await github.rest.pulls.listRequestedReviewers({ ...context.repo, pull_number: prNumber });
  const pending = requested.users.some(u => review.isCopilot(u.login));
  if (request || pending) {
    if (waitingOnly && current.description === REVIEW_FAILED) return;
    if ((reviewFailed && !pending) || (stale && !retry)) return status(args, 'error', REVIEW_FAILED);
    if (!current || current.description !== WAITING) await status(args, 'pending', WAITING);
    return;
  }
  if (interrupted && current.description.endsWith('(retry)')) {
    return status(args, 'error', 'Acceptance retry timed out. Re-run Review: request.');
  }
  await status(args, 'pending', `Verifying issue #${contract.issue.number} against ${headSha.slice(0, 7)}${recover ? ' (retry)' : ''}`);
  try {
    await github.rest.actions.createWorkflowDispatch({
      ...context.repo, workflow_id: WORKFLOW, ref: pr.base.ref,
      inputs: { pr_number: String(prNumber), head_sha: headSha, issue_number: String(contract.issue.number), contract: contract.hash }
    });
    core.info(`Dispatched ${WORKFLOW} for PR #${prNumber} at ${headSha}.`);
  } catch (error) {
    await status(args, 'error', recover ? 'Acceptance dispatch failed. Re-run Review: request.' : RETRY);
    throw error;
  }
}

function parseEvidence(result, ids) {
  let rows;
  try {
    const output = JSON.parse(result);
    if (!output || output.errors?.length || !Array.isArray(output.items) || output.items.length !== 1 || output.items[0]?.type !== 'noop') return;
    rows = JSON.parse(output.items[0].message);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return;
  }
  if (!Array.isArray(rows) || rows.length !== ids.length) return;
  if (rows.every((row, i) => row?.id === ids[i] && ['passed', 'failed', 'unverified'].includes(row.state) &&
    typeof row.evidence === 'string' && row.evidence.trim() && row.evidence.length <= 400)) return rows;
}

async function publicationTarget({ github, context }) {
  const { pr_number, head_sha, issue_number, contract } = context.payload.inputs;
  const live = await loadPR({ github, context, prNumber: Number(pr_number), headSha: head_sha });
  if (!live) return;
  const approved = await checkedContract({ github, context, pr: live.pr });
  if (!approved?.hash || approved.hash !== contract || String(approved.issue.number) !== issue_number) {
    await status({ github, context, pr: live.pr }, 'error', 'Approved issue or link changed. Review and recheck.');
    return;
  }
  return { ...live, ...approved };
}

async function publish({ github, context, core, result }) {
  const target = await publicationTarget({ github, context });
  if (!target) return core.setFailed('PR or contract changed, or engineering checks are not green. Not publishing evidence.');
  const { pr, issue, ids } = target;
  const rows = parseEvidence(result, [...ids, 'Scope', 'Maintainability', 'Review guide']);
  const args = { github, context, pr, core, issue, hash: target.hash };
  if (!rows) {
    const interrupted = !result && !target.current?.description?.endsWith('(retry)');
    await status(args, 'error', interrupted ? RETRY : 'Unverified: incomplete or invalid evidence. Re-run Review: request.');
    return core.setFailed('Expected evidence for each criterion, scope, maintainability and the final review guide.');
  }
  const failed = rows.filter(r => r.state === 'failed').length;
  const unknown = rows.filter(r => r.state === 'unverified').length;
  const passed = rows.slice(0, ids.length).filter(r => r.state === 'passed').length;
  const summary = `${passed}/${ids.length} passed (criteria); all checks: ${failed} failed; ${unknown} unverified`;
  const body = [
    `### Acceptance for #${issue.number} at \`${pr.head.sha}\``, '', summary, '',
    '| Check | Result | Evidence |', '| --- | --- | --- |',
    ...rows.map(r => `| ${r.id} | ${r.state} | \`${r.evidence.replace(/[\r\n`|@]/g, ' ')}\` |`),
    '', failed || unknown ? 'Resolve mismatches and supply missing evidence before merge.' : 'Ready for human approval.'
  ].join('\n');
  await github.rest.issues.createComment({ ...context.repo, issue_number: pr.number, body });
  await status(args, failed ? 'failure' : unknown ? 'error' : 'success', `${summary} ${binding(target)}`);
  await core.summary.addRaw(body).write();
  if (policy.remediation.enabled && failed && !unknown && await isAgentPR(args)) core.setOutput('correct', 'true');
  if (failed || unknown) core.setFailed(summary);
}

async function correct({ github, context, core }) {
  if (!policy.remediation.enabled) return core.notice('Automatic correction disabled by FACTORY.md.');
  // The user token can comment on a PR but need not read or publish commit statuses.
  const { pr_number, issue_number, head_sha, contract } = context.payload.inputs;
  const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: Number(pr_number) });
  if (pr.state !== 'open' || pr.draft || pr.head.sha !== head_sha || !await isAgentPR({ github, context, pr })) return;
  const approved = await contractFor({ github, context, pr });
  if (approved?.hash !== contract || String(approved?.issue?.number) !== issue_number) {
    return core.setFailed('Issue or dependency approval changed. Not requesting a correction.');
  }
  const params = { ...context.repo, issue_number: pr.number };
  const comments = await github.paginate(github.rest.issues.listComments, { ...params, per_page: 100 });
  const { data: user } = await github.rest.users.getAuthenticated();
  if (comments.some(c => c.user?.id === user.id && c.body?.includes(CORRECTION))) {
    return core.notice('One correction requested already. Human intervention required.');
  }
  await github.rest.issues.createComment({
    ...params,
    body: `@copilot Correct only demonstrated failures in the ForgeFlow report for ${head_sha}. Remove unrelated changes; do not implement observations or broaden scope. Keep issue #${issue_number} unchanged. Update tests and the review guide as needed and push the correction to this branch.\n${CORRECTION}`
  });
}

module.exports = { schedule, publish, correct, reconcile, framework, status, contractFor, HANDOFF };
