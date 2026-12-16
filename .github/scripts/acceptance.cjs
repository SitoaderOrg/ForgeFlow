const { approvalFor, blockers, implementation, eligibility, isAgentPR, isReady } = require('./contract.cjs');
const quality = require('./pr-quality.cjs');
const labels = require('./labels.cjs');
const review = require('./review.cjs');
const delivery = require('./delivery.cjs');
const { policy } = require('./factory.cjs');
const { checkPolicyChange, FactoryReviewRequired } = require('./reviewability.cjs');

const STATUS = 'gate/acceptance';
const WORKFLOW = 'gate-acceptance.lock.yml';
const CORRECTION = '<!-- forgeflow:acceptance-correction -->';
const WAITING = 'Waiting for Copilot review';
const RETRY = 'Acceptance interrupted; watchdog will retry once.';
const REVIEW_FAILED = 'Copilot review unavailable. Check review settings and re-run Review: request.';
const NO_CONTRACT = 'No ForgeFlow implementation contract linked';
const HANDOFF = 'Review dispatch failed. Watchdog will retry once.';
const RESUMING = 'Retrying review handoff';
const SECURITY_RETRY = 'Security dispatch failed; watchdog will retry once';
const FACTORY_REVIEW_NOTICE = '<!-- forgeflow:factory-review -->';

// A commit status outlives edits to the issue, its relationships and the PR.
const binding = ({ issue, hash }) => `[#${issue.number} ${hash.slice(0, 16)}]`;

async function status({ github, context, pr, issue, hash, core }, state, description, nextAction) {
  const { data } = await github.rest.repos.createCommitStatus({
    ...context.repo, sha: pr.head.sha, context: STATUS, state, description,
    target_url: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`
  });
  await quality.mirrorGate({
    github, context, core, prNumber: pr.number, sha: pr.head.sha, rev: quality.revision(pr), status: data
  }, 'acceptance', state, Boolean(issue && hash));
  if (issue) {
    const next = state === 'success' ? 'Wait for the final gate/security check before approval.' :
      state === 'failure' ? 'Inspect the failed rows on the PR. Correct only those failures; no scope expansion.' :
        state === 'pending' || description === RETRY ? 'No action while verification is running.' :
          `Maintainer: resolve the reported condition, then run \`gh workflow run review-request.yml -f pr_number=${pr.number} -f retry_acceptance=true\`.`;
    await delivery.update({ github, context, core, pr, issue, hash }, `Acceptance: ${description.split(' [#')[0]}`, nextAction || next);
  }
  return data.id;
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
  return { pr, current: data.statuses.find(s => s.context === STATUS), security: data.statuses.find(s => s.context === 'gate/security'),
    revisionChanged, frameworkOnly, checkedAt: engineering?.updated_at };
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
  const { ids, error } = implementation(issue);
  if (issue.state !== 'open' || !isReady(issue) || blockers(issue).length || error) {
    return { issue, error: `Review issue #${issue.number}, resolve blockers and reapply ${policy.labels.authorized} before rechecking.` };
  }
  const live = await eligibility({ github, context, issue });
  if (hash !== live.hash || live.waiting.length) {
    return { issue, error: `Issue #${issue.number} or prerequisites changed. Check delivery and approval.` };
  }
  return { issue, hash, ids, automatic: live.automatic };
}

async function checkedContract(args) {
  try {
    return await contractFor(args);
  } catch (error) {
    await status(args, 'error', 'Unable to verify approval or prerequisites. Inspect the gate run.');
    throw error;
  }
}

function matchesAcceptance({ pr, current }, contract) {
  return current?.state === 'success' && quality.parseRevision(current.description) === quality.revision(pr) &&
    (contract ? !contract.error && current.description.endsWith(binding(contract)) :
      current.description.startsWith(`${NO_CONTRACT} [rev `));
}

async function reconcile({ github, context, core, prNumber, headSha, issue }) {
  const live = await loadPR({ github, context, prNumber, headSha, inspect: true });
  if (!live) return;
  const args = { github, context, core, pr: live.pr };
  if (live.revisionChanged) await quality.clearResults(args);
  if (!['success', 'failure'].includes(live.current?.state)) return;
  if (live.current.state === 'failure') {
    const contract = await contractFor(args);
    if (!contract?.hash || !live.current.description.endsWith(binding(contract))) {
      await quality.clearResults(args, [...labels.outcomes('acceptance'), ...labels.securityResults]);
    }
    return;
  }
  const contract = await checkedContract(args);
  const matches = live.frameworkOnly ? !contract && live.current.description === NO_CONTRACT : matchesAcceptance(live, contract);
  if (!matches || live.revisionChanged) {
    await status({ ...args, issue: contract?.issue || issue }, 'error',
      contract?.error || 'Approval, closing link or PR changed. Review the contract and recheck the pipeline.');
  }
}

async function updateFactoryReviewNotice({ github, context, core, pr }, text, create = false) {
  const params = { ...context.repo, issue_number: pr.number };
  try {
    const comments = await github.paginate(github.rest.issues.listComments, { ...params, per_page: 100 });
    const previous = comments.find(c => c.user?.login === 'github-actions[bot]' && c.body?.startsWith(`${FACTORY_REVIEW_NOTICE}\n`));
    const body = `${FACTORY_REVIEW_NOTICE}\n${text}`;
    if ((!previous && !create) || previous?.body === body) return;
    const { data: live } = await github.rest.pulls.get({ ...context.repo, pull_number: pr.number });
    if (live.state !== 'open' || live.head.sha !== pr.head.sha || live.base.ref !== pr.base.ref) return;
    if (previous) await github.rest.issues.updateComment({ ...context.repo, comment_id: previous.id, body });
    else await github.rest.issues.createComment({ ...params, body });
  } catch (error) {
    // The commit status is authoritative even when commenting is unavailable.
    core.warning(`Could not update factory review notice on PR #${pr.number}: ${error.message}`);
  }
}

// Called by the existing base-branch labeler. Never check out or run PR code here.
async function framework({ github, context, core, prNumber, headSha }) {
  const params = { ...context.repo, pull_number: prNumber };
  const files = await github.paginate(github.rest.pulls.listFiles, { ...params, per_page: 100 });
  const { data: pr } = await github.rest.pulls.get(params);
  if (pr.state !== 'open' || pr.head.sha !== headSha || pr.base.ref !== context.payload.repository.default_branch) return;
  if (pr.changed_files !== files.length) throw new Error('Cannot confirm framework-only diff.');
  // An empty diff, e.g. Copilot's "Initial plan" commit, has no scope yet; the next push re-checks it.
  if (!files.length) return;
  const args = { github, context, core, pr };
  const appChanges = files.some(f => [f.filename, f.previous_filename].some(name => name?.startsWith('apps/')));
  if (!appChanges) await quality.clearResults(args);
  try {
    await checkPolicyChange({ ...args, files });
  } catch (error) {
    const run = `[scope-check run](${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId})`;
    const sha = `\`${headSha.slice(0, 7)}\``;
    if (error instanceof FactoryReviewRequired) {
      await status(args, 'error', 'Independent review required. Approve the current commit, then re-run the scope check.');
      const notice = `**Independent review required** for ${sha}. No acceptance test failed in this scope check.\n\n` +
        `This PR changes protected factory files: ${error.files.map(p => `\`${p}\``).join(', ')}.\n\n` +
        `**Reviewer:** Someone other than the PR author with write access or higher must submit an **Approve** review on ${sha}.\n\n` +
        `**After approval:** Select **Re-run failed jobs** on the ${run}. No code change is needed for this blocker.`;
      await updateFactoryReviewNotice(args, notice, true);
      await core.summary.addRaw(notice).write();
    } else {
      await status(args, 'error', 'Factory scope check could not validate this change. Inspect the linked run.');
      await updateFactoryReviewNotice(args, `**Factory scope could not be verified** for ${sha}. See the ${run} for the error.`);
    }
    throw error;
  }
  await updateFactoryReviewNotice(args, '**Independent review is no longer blocking this PR.** See the current checks for other requirements.');
  if (appChanges) return;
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
  await quality.setGateStatus({ github, context, sha: headSha, gate: 'security', state: 'success',
    description: 'Application security not applicable: framework-only diff', rev: quality.revision(pr), targetUrl: pr.html_url });
}

// Bind the separate workflow to one successful acceptance status, even across
// retries, reapprovals or metadata edits on the same commit.
async function securityTarget({ github, context, core, prNumber, headSha, acceptanceId, baseSha }) {
  const live = await loadPR({ github, context, prNumber, headSha });
  if (!live?.current?.id || live.current.state !== 'success' || live.pr.mergeable === false ||
      (acceptanceId && String(live.current.id) !== acceptanceId) || (baseSha && live.pr.base.sha !== baseSha)) return;
  const args = { github, context, core, pr: live.pr };
  const contract = await checkedContract(args);
  if (!matchesAcceptance(live, contract) || await review.reviewState(args) !== 'reviewed') return;
  return { ...args, ...contract, acceptanceId: String(live.current.id), security: live.security };
}

async function securityStatus(args, state, description) {
  const { github, context, core, pr, acceptanceId } = args;
  await quality.setGateStatus({
    github, context, core, prNumber: pr.number, sha: pr.head.sha, gate: 'security', state,
    description: `${description} [acceptance ${acceptanceId}]`, rev: quality.revision(pr),
    targetUrl: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`
  });
  if (args.issue) {
    const next = state === 'success' ? 'Maintainer: check the evidence and outstanding review threads, approve and merge.' :
      state === 'pending' || description === SECURITY_RETRY ? 'Wait for the final gate/security check before approval.' :
        `Inspect gate/security and any repairs. To retry: \`gh workflow run gate-security.yml -f pr_number=${pr.number} -f head_sha=${pr.head.sha}\`.`;
    await delivery.update(args, `Security: ${description}`, next);
  }
}

async function dispatchSecurity(args, recovery = false) {
  const { github, context, pr, acceptanceId } = args;
  await securityStatus(args, 'pending', recovery ? 'Retrying security handoff' : 'Waiting for security checks');
  try {
    await github.rest.actions.createWorkflowDispatch({
      ...context.repo, workflow_id: 'gate-security.yml', ref: pr.base.ref,
      inputs: { pr_number: String(pr.number), head_sha: pr.head.sha, acceptance_id: acceptanceId }
    });
  } catch (error) {
    await securityStatus(args, 'error', recovery ? 'Security dispatch failed. Retry manually.' : SECURITY_RETRY);
    throw error;
  }
}

async function accepted(args, description) {
  const { github, context, core, pr } = args;
  const suffix = args.issue ? ` ${binding(args)}` : '';
  const rev = quality.revision(pr);
  // Never expose a previous green security check alongside a new acceptance on the same SHA.
  if (args.security?.state === 'success') {
    await quality.setGateStatus({ github, context, core, prNumber: pr.number, sha: pr.head.sha,
      gate: 'security', state: 'pending', description: 'Awaiting acceptance publication', rev, targetUrl: pr.html_url });
  }
  const id = await status(args, 'success', `${description} [rev ${rev}]${suffix}`);
  if (!id) throw new Error('Missing published acceptance status ID.');
  await dispatchSecurity({ ...args, acceptanceId: String(id) });
}

// A forced engineering rerun can clear the display without changing the SHA.
// Restore only evidence still bound to this approval and security handoff.
async function restoreResults(args, { current, security }) {
  const { github, context, core, pr } = args;
  const rev = quality.revision(pr);
  const results = [];
  if (!current.description.startsWith(NO_CONTRACT)) results.push(['acceptance', current, labels.passedLabel('acceptance')]);
  if (security?.description?.includes(`[acceptance ${current.id}]`) && quality.parseRevision(security.description) === rev &&
      ['success', 'failure'].includes(security.state)) {
    results.push(['security', security, security.state === 'success' ? labels.passedLabel('security') : labels.failedLabel('security')]);
  }
  const missing = results.filter(([, , name]) => !pr.labels.some(l => l.name === name));
  if (!missing.length || pr.mergeable === false || await review.reviewState(args) !== 'reviewed') return;
  if (!matchesAcceptance({ pr, current }, await contractFor(args))) return;
  for (const [gate, status, name] of missing) {
    await quality.syncLabels({ github, context, core, prNumber: pr.number, sha: pr.head.sha, rev, status }, labels.outcomes(gate), name);
  }
}

async function schedule({ github, context, core, prNumber, headSha, retry = false, waitingOnly = false, reviewFailed = false }) {
  const live = await loadPR({ github, context, prNumber, headSha });
  if (!live) return;
  const { pr, current } = live;
  const args = { github, context, core, pr };
  if (current?.state === 'success' && quality.parseRevision(current.description) === quality.revision(pr) && !retry) {
    try {
      await restoreResults(args, live);
    } catch (error) {
      core.warning(`Could not restore verification labels: ${error.message}`);
    }
    if (!waitingOnly) return;
    const { security } = live;
    const same = security?.description?.includes(`[acceptance ${current.id}]`);
    const expired = Date.now() - Date.parse(same ? security.updated_at : current.updated_at) > 60 * 60 * 1000;
    const lost = same ? security.description.startsWith(SECURITY_RETRY) : expired;
    if (!lost && !(expired && security?.state === 'pending')) return;
    const target = await securityTarget({ github, context, core, prNumber, headSha, acceptanceId: String(current.id) });
    if (!target) return;
    if (lost) return dispatchSecurity(target, true);
    return securityStatus(target, 'error', 'Security timed out. Inspect the run before retrying.');
  }
  const stale = current?.state === 'pending' && Date.now() - Date.parse(current.updated_at) > 60 * 60 * 1000;
  const missing = !current && Date.now() - Date.parse(live.checkedAt) > 60 * 60 * 1000;
  const handoff = waitingOnly && (current?.description === HANDOFF || missing || (stale && current.description === RESUMING));
  const interrupted = stale && current.description?.startsWith('Verifying issue #');
  const recover = waitingOnly && (current?.description === RETRY || interrupted);
  if (waitingOnly && !handoff && !recover && ![WAITING, REVIEW_FAILED].includes(current?.description)) return;
  if (!waitingOnly && current && current.state !== 'success' && ![WAITING, RESUMING, HANDOFF].includes(current.description) && !retry) return;
  const contract = await checkedContract(args);
  args.issue = contract?.issue;
  args.hash = contract?.hash;
  if (contract?.error) return status(args, 'error', contract.error);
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
  const reviewed = await review.reviewState(args);
  if (reviewed !== 'reviewed') {
    if (waitingOnly && current.description === REVIEW_FAILED) return;
    if ((reviewFailed && reviewed !== 'pending') || (stale && !retry)) return status(args, 'error', REVIEW_FAILED);
    if (!current || current.description !== WAITING) await status(args, 'pending', WAITING);
    return;
  }
  if (!contract) return accepted({ ...args, security: live.security }, NO_CONTRACT);
  if (interrupted && current.description.endsWith('(retry)')) {
    return status(args, 'error', 'Acceptance retry timed out. Re-run Review: request.');
  }
  await status(args, 'pending', `Verifying issue #${contract.issue.number} against ${headSha.slice(0, 7)}${recover ? ' (retry)' : ''}`);
  try {
    await github.rest.actions.createWorkflowDispatch({
      ...context.repo, workflow_id: WORKFLOW, ref: pr.base.ref,
      inputs: { pr_number: String(prNumber), head_sha: headSha, issue_number: String(contract.issue.number), contract: contract.hash,
        revision: quality.revision(pr), protected_areas: JSON.stringify(policy.delegation['require-human-approval']) }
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
    (row.id !== 'Scope' || (Array.isArray(row.protectedAreas) &&
      row.protectedAreas.length === new Set(row.protectedAreas).size &&
      row.protectedAreas.every(area => policy.delegation['require-human-approval'].includes(area)))) &&
    typeof row.evidence === 'string' && row.evidence.trim() && row.evidence.length <= 400)) return rows;
}

async function publicationTarget({ github, context }) {
  const { pr_number, head_sha, issue_number, contract } = context.payload.inputs;
  const live = await loadPR({ github, context, prNumber: Number(pr_number), headSha: head_sha });
  if (!live || live.current?.state !== 'pending' || context.payload.inputs.revision !== quality.revision(live.pr) ||
      await review.reviewState({ github, context, pr: live.pr }) !== 'reviewed') return;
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
  const args = { github, context, pr, core, issue, hash: target.hash };
  if (context.payload.inputs.protected_areas !== JSON.stringify(policy.delegation['require-human-approval'])) {
    await status(args, 'error', 'Protected-area policy mismatch. Re-run acceptance against current policy.');
    return core.setFailed('Scope was not assessed against the current protected areas.');
  }
  const rows = parseEvidence(result, [...ids, 'Scope', 'Maintainability', 'Review guide']);
  if (!rows) {
    const interrupted = !result && !target.current?.description?.endsWith('(retry)');
    await status(args, 'error', interrupted ? RETRY : 'Unverified: incomplete or invalid evidence. Re-run Review: request.');
    return core.setFailed('Expected evidence for each criterion, scope, maintainability and the final review guide.');
  }
  const scope = rows[ids.length];
  const needsReview = scope.protectedAreas.length > 0 && (target.automatic || scope.state !== 'passed');
  const next = 'Maintainer: inspect the cited diff. Remove the protected change or authorize an issue that explicitly covers it, then recheck the PR.';
  if (needsReview && scope.state === 'passed') scope.state = 'failed';
  const failed = rows.filter(r => r.state === 'failed').length;
  const unknown = rows.filter(r => r.state === 'unverified').length;
  const passed = rows.slice(0, ids.length).filter(r => r.state === 'passed').length;
  const summary = `${passed}/${ids.length} passed (criteria); all checks: ${failed} failed; ${unknown} unverified`;
  const body = [
    `### Acceptance for #${issue.number} at \`${pr.head.sha}\``, '', summary, '',
    '| Check | Result | Evidence |', '| --- | --- | --- |',
    ...rows.map(r => `| ${r.id} | ${r.state} | \`${r.evidence.replace(/[\r\n`|@]/g, ' ')}\` |`),
    '', ...(scope.protectedAreas.length ? [`Protected areas in the diff: ${scope.protectedAreas.map(a => `\`${a}\``).join(', ')}.`, ''] : []),
    needsReview ? next : failed || unknown ? 'Resolve mismatches and supply missing evidence before merge.' : 'Wait for `gate/security` before human approval.'
  ].join('\n');
  await github.rest.issues.createComment({ ...context.repo, issue_number: pr.number, body });
  if (needsReview) await status(args, 'error', `Protected change requires maintainer review ${binding(target)}`, next);
  else if (failed || unknown) await status(args, failed ? 'failure' : 'error', `${summary} ${binding(target)}`);
  else await accepted({ ...args, security: target.security }, summary);
  await core.summary.addRaw(body).write();
  if (!needsReview && policy.remediation.enabled && failed && !unknown && await isAgentPR(args)) core.setOutput('correct', 'true');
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

module.exports = { schedule, publish, correct, reconcile, framework, status, contractFor, HANDOFF, securityTarget, securityStatus, dispatchSecurity };
