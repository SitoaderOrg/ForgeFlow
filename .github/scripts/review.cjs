// Copilot code review -> one stacked fix (used via actions/github-script).
//
// Once every gate passed, the review-request workflow requests a Copilot code review. Its inline
// comments are handed to the review-comments fixer in one batch, which addresses them all in a
// single stacked PR (`review-remediation`). The relay merges it like any other repair, re-checks
// every gate (a review fix can touch anything) and answers each Copilot thread: applied comments
// are resolved, skipped ones get the agent's reason. Once the fixes passed the gates and every
// comment was applied, Copilot reviews the result again (and can approve the final commit). Its
// comments get another fix round while `remediation.review-rounds` allows; after the last round
// they are left to the author.

const path = require('path');
const { reviewLabels, lateResults } = require('./labels.cjs');

const quality = () => require(path.join(__dirname, 'pr-quality.cjs'));
const remediation = () => require(path.join(__dirname, 'remediation.cjs'));

const REVIEW_LABEL = 'review-remediation';
const REVIEW_FIXER = 'fix-review-comments.lock.yml';
const MAX_COMMENT_LENGTH = 1200;
const MAX_REASON_LENGTH = 500;

// REST reports the reviewer as `copilot-pull-request-reviewer[bot]`, GraphQL without `[bot]`.
const isCopilot = (login) => /^copilot(-pull-request-reviewer)?(\[bot\])?$/i.test(String(login || ''));

/** Automatic review fix rounds per PR, never more than the per-fixer repair budget. */
function reviewRounds() {
  const { remediation: policy } = require('./factory.cjs').policy;
  return Math.min(policy['review-rounds'] ?? 2, policy['max-attempts']);
}

const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line
          comments(first: 1) { nodes { databaseId body url author { login } } }
        }
      }
    }
  }
}`;

const RESOLVE_MUTATION = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }';

/** Review threads on a PR opened by Copilot. */
async function copilotThreads({ github, context, prNumber }) {
  const { owner, repo } = context.repo;
  const threads = [];
  let cursor = null;
  do {
    const data = await github.graphql(THREADS_QUERY, { owner, repo, number: prNumber, cursor });
    const page = data.repository.pullRequest.reviewThreads;
    for (const thread of page.nodes) {
      const first = thread.comments.nodes[0];
      if (!first || !isCopilot(first.author && first.author.login)) continue;
      threads.push({
        id: thread.id,
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
        path: thread.path,
        line: thread.line,
        commentId: first.databaseId,
        body: first.body || '',
        url: first.url
      });
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return threads;
}

/** Findings handed to the agent: one block per comment, keyed by its comment id. */
function reviewFindings(threads) {
  return threads
    .map((t) => {
      const body = t.body.length > MAX_COMMENT_LENGTH ? `${t.body.slice(0, MAX_COMMENT_LENGTH)}\n...[comment truncated]` : t.body;
      return `[comment ${t.commentId}] ${t.path}${t.line ? `:${t.line}` : ''}\n${body.trim()}`;
    })
    .join('\n\n');
}

/**
 * Hand the open Copilot review comments of a PR to the review-comments fixer, all in one batch.
 * Only once every gate passed on the head commit (so it never races the gate agents), and at
 * most `remediation.review-rounds` times per PR. A further round needs Copilot's review of a
 * commit no earlier fixer run started from (the confirmation review of a merged fix). A stacked
 * PR the relay superseded after a merge conflict gives its round back.
 * @returns {Promise<{result: string, comments: number}>}
 */
async function addressCopilotReview({ github, context, core, prNumber }) {
  const { owner, repo } = context.repo;
  const q = quality();
  const skip = (result) => {
    core.info(`PR #${prNumber}: not addressing the Copilot review (${result}).`);
    return { result, comments: 0 };
  };

  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  if (pr.state !== 'open') return skip('not-open');
  if (pr.head.repo && pr.head.repo.full_name !== `${owner}/${repo}`) return skip('fork');
  if (pr.labels.some((l) => q.REMEDIATION_LABELS.includes(l.name))) return skip('stacked-pr');
  const args = { github, context, core, pr };
  if (pr.draft) {
    await q.clearResults(args, lateResults);
    return skip('draft');
  }

  const status = await q.getQualityStatus({ github, context, sha: pr.head.sha });
  if (!status || status.state !== 'success' || status.revision !== q.revision(pr)) {
    if (!status || status.revision !== q.revision(pr)) await q.clearResults(args);
    else await q.clearResults(args, lateResults);
    return skip('gates-not-green');
  }
  if (status.description?.startsWith('Application gates not applicable:')) return skip('framework-only');

  const openThreads = async () => (await copilotThreads({ github, context, prNumber })).filter(t => !t.resolved && !t.outdated);
  // A review is not an approval. Only surface action when the automated round
  // cannot handle the remaining threads; do not spend a second repair attempt.
  async function showReview(threads, repairing = false) {
    if (repairing) return q.clearResults(args, lateResults);
    try {
      const state = await reviewState(args);
      const current = state === 'reviewed';
      const open = (current || state === 'updated') && (threads ?? await openThreads()).length;
      const desired = open ? reviewLabels[1] : current ? reviewLabels[0] : undefined;
      const managed = current ? reviewLabels : lateResults;
      if (!desired && !pr.labels.some(l => managed.includes(l.name))) return;
      await q.syncLabels({ github, context, core, prNumber, sha: pr.head.sha, rev: status.revision }, managed, desired);
    } catch (error) {
      core.warning(`Could not refresh Copilot review labels: ${error.message}`);
      await q.clearResults(args, reviewLabels);
    }
  }

  let runs = [];
  try {
    runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
      owner,
      repo,
      workflow_id: REVIEW_FIXER,
      branch: pr.head.ref,
      event: 'workflow_dispatch',
      per_page: 100
    });
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  // Active runs have no conclusion yet and count too; cancelled/skipped ones never reached the agent.
  // A review fix the relay superseded after a merge conflict gives its round back (once: a
  // second conflict is blocked by the relay).
  const counted = runs.filter((r) => !['cancelled', 'skipped'].includes(r.conclusion));
  const rounds = reviewRounds();
  if (counted.length) {
    const superseded = (
      await github.paginate(github.rest.pulls.list, { owner, repo, state: 'closed', base: pr.head.ref, per_page: 100 })
    ).filter((p) => [REVIEW_LABEL, remediation().SUPERSEDED_LABEL].every((name) => p.labels.some((l) => l.name === name)));
    const used = counted.length - superseded.length;
    // Not the review an earlier round already handled (its comments were all skipped, or the
    // fix has not been reviewed yet).
    const another = used < rounds && !counted.some((r) => r.head_sha === pr.head.sha) &&
      (await reviewState(args)) === 'reviewed';
    if (used >= 1 && !another) {
      await showReview(undefined, runs.some(r => !r.conclusion));
      return skip('already-addressed');
    }
  }

  const threads = await openThreads();
  if (!threads.length) {
    await showReview(threads);
    return skip('no-comments');
  }

  const result = await remediation().dispatchRemediation({
    github,
    context,
    core,
    prNumber,
    headRef: pr.head.ref,
    workflow: REVIEW_FIXER,
    findings: reviewFindings(threads),
    stackedLabel: REVIEW_LABEL,
    maxAttempts: rounds
  });
  if (result === 'dispatched') {
    // Keep the PR out of human review until the fixes landed and every gate re-checked them.
    await q.setQualityStatus({
      github,
      context,
      sha: pr.head.sha,
      state: 'pending',
      summary: `Addressing ${threads.length} Copilot review comment(s)`,
      rev: q.revision(pr),
      targetUrl: `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`
    });
  }
  await showReview(threads, ['dispatched', 'in-progress', 'pending-stacked-pr'].includes(result));
  return { result, comments: threads.length };
}

/**
 * Decisions the agent listed in its stacked PR body, one per line:
 * `- applied <comment id>: <note>` or `- skipped <comment id>: <reason>`.
 */
function parseReviewDecisions(body) {
  const decisions = new Map();
  const re = /^[ \t]*[-*][ \t]*(applied|skipped)[ \t]+(?:comment[ \t]+)?#?(\d+)[ \t]*(?:[:\u2014-][ \t]*(.*))?$/gim;
  for (const match of String(body || '').matchAll(re)) {
    decisions.set(Number(match[2]), {
      decision: match[1].toLowerCase(),
      commentId: Number(match[2]),
      reason: (match[3] || '').trim().slice(0, MAX_REASON_LENGTH)
    });
  }
  return [...decisions.values()];
}

/**
 * After the relay merged a `review-remediation` PR: reply to every Copilot thread the agent
 * made a decision on, and resolve the applied ones. Skipped threads stay open for the author.
 */
async function answerCopilotReview({ github, context, core, prNumber, stacked, sha }) {
  const { owner, repo } = context.repo;
  const decisions = parseReviewDecisions(stacked.body);
  if (!decisions.length) {
    core.warning(`Stacked PR #${stacked.number} lists no review decisions; Copilot threads left as they are.`);
    return [];
  }
  const threads = new Map((await copilotThreads({ github, context, prNumber })).map((t) => [t.commentId, t]));
  const answered = [];
  for (const d of decisions) {
    const thread = threads.get(d.commentId);
    if (!thread || thread.resolved) continue;
    const body =
      d.decision === 'applied'
        ? `✅ Applied in ${sha.slice(0, 7)} (stacked PR #${stacked.number}).${d.reason ? ` ${d.reason}` : ''}`
        : `⏭️ Not applied by the review-comments fixer (stacked PR #${stacked.number}): ${d.reason || 'no reason given'}. Left for the author.`;
    try {
      await github.rest.pulls.createReplyForReviewComment({ owner, repo, pull_number: prNumber, comment_id: d.commentId, body });
      if (d.decision === 'applied') await github.graphql(RESOLVE_MUTATION, { id: thread.id });
      answered.push(d);
    } catch (e) {
      core.warning(`Could not answer Copilot comment ${d.commentId}: ${e.message}`);
    }
  }
  core.info(`Answered ${answered.length} Copilot review thread(s) on PR #${prNumber}.`);
  return answered;
}

// Review requests are per head; the automatic fix budget remains per PR.
async function reviewState({ github, context, pr }) {
  const { owner, repo } = context.repo;
  const params = { owner, repo, pull_number: pr.number };
  const { data: requested } = await github.rest.pulls.listRequestedReviewers(params);
  if ((requested.users || []).some((u) => isCopilot(u.login))) return 'pending';
  const reviews = (await github.paginate(github.rest.pulls.listReviews, { ...params, per_page: 100 })).filter(
    (r) => isCopilot(r.user?.login) && !['DISMISSED', 'PENDING'].includes(r.state)
  );
  if (!reviews.length) return 'initial';
  return reviews.some(r => r.commit_id === pr.head.sha) ? 'reviewed' : 'updated';
}

async function copilotReviewRequest({ github, context, prNumber }) {
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const state = await reviewState({ github, context, pr });
  if (state === 'pending') return { request: '', reason: 'A Copilot review is already requested.' };
  if (state === 'reviewed') return { request: '', reason: 'Copilot already reviewed this commit.' };
  if (state === 'initial') return { request: 'initial', reason: 'Copilot has not reviewed this PR yet.' };

  const reviewFix = (await github.paginate(github.rest.pulls.list, { owner, repo, state: 'closed', base: pr.head.ref, per_page: 100 }))
    .some((p) => p.merged_at && p.merge_commit_sha === pr.head.sha && p.labels.some((l) => l.name === REVIEW_LABEL));
  if (!reviewFix) {
    return { request: 'updated', reason: 'The current commit has not been reviewed.' };
  }
  // Applied comments were resolved when the fix merged; an open one was skipped (or left
  // unanswered). Copilot does not remember earlier rounds and would raise it again, so it would
  // not approve either: leave the open comments to the author instead.
  const open = (await copilotThreads({ github, context, prNumber })).filter((t) => !t.resolved).length;
  if (open) {
    return { request: '', reason: `${open} Copilot comment(s) are still open (not applied by the review fix); they are left to the author.` };
  }
  return { request: 'confirmation', reason: 'Every Copilot comment was applied: Copilot confirms the final commit.' };
}

/**
 * Right after requesting a Copilot review: wait for Copilot's review of `headSha` and hand its
 * comments to the review-comments fixer at once (while a review fix round is left). The
 * `pull_request_review` run that Copilot's review starts is held for approval (its actor is
 * Copilot), so without this the hand-over and acceptance wait for the watchdog. Bounded: stops when the PR is closed or gets a new head commit (a new pipeline
 * run takes over), and after `timeoutMs` without a review (the watchdog takes over).
 * @returns {Promise<{result: 'reviewed'|'not-open'|'head-changed'|'timeout', address?: string, comments?: number}>}
 */
async function awaitCopilotReview({ github, context, core, prNumber, headSha, sleep, timeoutMs = 900000, intervalMs = 20000 }) {
  const { owner, repo } = context.repo;
  const polls = Math.max(1, Math.ceil(timeoutMs / intervalMs));
  for (let poll = 1; ; poll++) {
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
    if (pr.state !== 'open') return { result: 'not-open' };
    if (pr.head.sha !== headSha) return { result: 'head-changed' };
    const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: prNumber, per_page: 100 });
    if (reviews.some((r) => isCopilot(r.user && r.user.login) && r.commit_id === headSha)) {
      core.info(`PR #${prNumber}: Copilot reviewed ${headSha.slice(0, 7)}.`);
      const { result, comments } = await addressCopilotReview({ github, context, core, prNumber });
      return { result: 'reviewed', address: result, comments };
    }
    if (poll >= polls) return { result: 'timeout' };
    await sleep(intervalMs);
  }
}

/**
 * Watchdog fallback for a lost `pull_request_review` event: address Copilot reviews on open PRs
 * into the default branch whose gates all passed.
 */
async function sweepCopilotReviews({ github, context, core }) {
  const { owner, repo } = context.repo;
  const base = (context.payload.repository && context.payload.repository.default_branch) || 'main';
  const pulls = await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', base, per_page: 100 });
  const dispatched = [];
  for (const pr of pulls) {
    try {
      const { reconcile, schedule } = require('./acceptance.cjs');
      const args = { github, context, core, prNumber: pr.number, headSha: pr.head.sha };
      await reconcile(args);
      const { result, comments } = await addressCopilotReview({ github, context, core, prNumber: pr.number });
      if (['no-comments', 'already-addressed', 'disabled'].includes(result)) {
        await schedule({ ...args, waitingOnly: true });
      }
      if (result === 'dispatched') dispatched.push({ number: pr.number, comments });
    } catch (e) {
      core.warning(`PR #${pr.number}: could not check the Copilot review: ${e.message}`);
    }
  }
  return dispatched;
}

module.exports = {
  REVIEW_LABEL,
  REVIEW_FIXER,
  isCopilot,
  copilotThreads,
  reviewFindings,
  addressCopilotReview,
  parseReviewDecisions,
  answerCopilotReview,
  copilotReviewRequest,
  reviewState,
  awaitCopilotReview,
  sweepCopilotReviews
};
