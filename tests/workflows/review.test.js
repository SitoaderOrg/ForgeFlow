import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  createContext,
  createCore,
  createGitHub,
  getScript,
  loadWorkflow,
  makeAgentRun,
  makePR,
  makeRun,
  quality,
  readWorkflow,
  runScript,
  SCRIPTS_DIR,
  seedQualityStatus
} from './helpers/harness.js';

// Copilot code review -> Fix: Copilot review comments -> one stacked PR (.github/scripts/review.cjs).

const review = createRequire(import.meta.url)(
  path.join(SCRIPTS_DIR, 'review.cjs')
);
const BRANCH = 'feat/sample';
const COPILOT = 'copilot-pull-request-reviewer';

const thread = (id, commentId, extra = {}) => ({
  id,
  path: `apps/${id}.js`,
  line: 7,
  comments: [
    { databaseId: commentId, body: `Fix ${commentId}.`, author: COPILOT }
  ],
  ...extra
});

async function world({ quality: state = 'success', threads, ...rest } = {}) {
  const pr = makePR({ number: 20, branch: BRANCH });
  const github = createGitHub({
    pulls: [pr],
    reviewThreads: { 20: threads ?? [thread('T1', 9001), thread('T2', 9002)] },
    ...rest
  });
  if (state) await seedQualityStatus(github, pr, state);
  return { github, pr: github.pr(20) };
}

const address = (github, core = createCore()) =>
  review.addressCopilotReview({
    github,
    context: createContext(),
    core,
    prNumber: 20
  });
const fixerDispatches = (github) =>
  github.state.dispatches.filter((d) => d.workflow_id === review.REVIEW_FIXER);

describe('review.cjs addressCopilotReview', () => {
  it('shows remaining feedback after the repair round and refreshes resolved threads without another dispatch', async () => {
    const { github, pr } = await world({
      threads: [thread('T1', 9001), thread('T2', 9002, { isOutdated: true })],
      runs: [makeRun({ id: 1, workflow: review.REVIEW_FIXER, branch: BRANCH })]
    });
    github.state.reviews = {
      20: [
        { user: { login: COPILOT }, commit_id: pr.head.sha, state: 'COMMENTED' }
      ]
    };
    await address(github);
    expect(github.labels(20)).toEqual(['review-action-required']);
    github.state.reviewThreads[20][0].isResolved = true;
    await address(github);
    expect(github.labels(20)).toEqual(['review-completed']);
    expect(fixerDispatches(github)).toHaveLength(0);
  });

  it.each(['pending', 'dismissed', 'previous', 'missing'])(
    'never presents a %s review as completed',
    async (state) => {
      const { github, pr } = await world({ threads: [] });
      pr.labels = [
        'review-completed',
        'acceptance-passed',
        'security-passed',
        'other'
      ].map((name) => ({ name }));
      if (state === 'pending')
        github.state.requestedReviewers = { 20: [COPILOT] };
      if (state !== 'missing')
        github.state.reviews = {
          20: [
            {
              user: { login: COPILOT },
              commit_id: state === 'previous' ? 'old' : pr.head.sha,
              state: state === 'dismissed' ? 'DISMISSED' : 'COMMENTED'
            }
          ]
        };
      await address(github);
      expect(github.labels(20)).toEqual(['other']);
    }
  );

  it('hands every open Copilot comment to the review-comments fixer in one dispatch', async () => {
    const { github, pr } = await world();
    github.state.reviews = {
      20: [{ user: { login: COPILOT }, commit_id: pr.head.sha }]
    };
    expect(await address(github)).toEqual({
      result: 'dispatched',
      comments: 2
    });
    const [dispatch] = fixerDispatches(github);
    expect(dispatch).toMatchObject({
      ref: BRANCH,
      inputs: { pr_number: '20' }
    });
    expect(dispatch.inputs.findings).toBe(
      '[comment 9001] apps/T1.js:7\nFix 9001.\n\n[comment 9002] apps/T2.js:7\nFix 9002.'
    );
    // Held out of human review until the fixes landed and the gates re-checked them.
    const [status] = github.qualityStatuses(pr.head.sha);
    expect(status.state).toBe('pending');
    expect(github.labels(20)).toEqual([]);
    expect(status.description).toContain(
      'Addressing 2 Copilot review comment(s)'
    );
  });

  it('ignores resolved, outdated and non-Copilot threads', async () => {
    const { github } = await world({
      threads: [
        thread('T1', 9001, { isResolved: true }),
        thread('T2', 9002, { isOutdated: true }),
        {
          ...thread('T3', 9003),
          comments: [
            { databaseId: 9003, body: 'Human note', author: 'octocat' }
          ]
        },
        thread('T4', 9004)
      ]
    });
    expect(await address(github)).toEqual({
      result: 'dispatched',
      comments: 1
    });
    expect(fixerDispatches(github)[0].inputs.findings).toMatch(
      /^\[comment 9004\]/
    );
  });

  it('truncates very long comments', async () => {
    const long = thread('T1', 9001);
    long.comments[0].body = 'x'.repeat(5000);
    const { github } = await world({ threads: [long] });
    await address(github);
    const { findings } = fixerDispatches(github)[0].inputs;
    expect(findings.length).toBeLessThan(1400);
    expect(findings).toContain('[comment truncated]');
  });

  it.each([
    ['pending', 'gates-not-green'],
    ['failure', 'gates-not-green'],
    [null, 'gates-not-green']
  ])('waits for the gates (pr-quality %s)', async (state, result) => {
    const { github } = await world({ quality: state });
    expect((await address(github)).result).toBe(result);
    expect(github.state.dispatches).toEqual([]);
  });

  it('stops after one round when the repair budget allows only one', async () => {
    const { github } = await world({
      runs: [makeRun({ id: 1, workflow: review.REVIEW_FIXER, branch: BRANCH })]
    });
    expect((await address(github)).result).toBe('already-addressed');
    expect(github.state.dispatches).toEqual([]);
  });

  describe('with two review rounds', () => {
    const { policy } = createRequire(import.meta.url)(
      path.join(SCRIPTS_DIR, 'factory.cjs')
    );
    const twoRounds = async (fn) => {
      const saved = policy.remediation;
      policy.remediation = {
        enabled: true,
        'max-attempts': 3,
        'review-rounds': 2
      };
      try {
        await fn();
      } finally {
        policy.remediation = saved;
      }
    };
    const fixerRun = (id, head_sha) =>
      makeRun({ id, workflow: review.REVIEW_FIXER, branch: BRANCH, head_sha });
    const reviewed = (github, sha) => {
      github.state.reviews = {
        20: [{ user: { login: COPILOT }, commit_id: sha, state: 'COMMENTED' }]
      };
    };

    it('addresses the confirmation review of the merged fix, then stops', () =>
      twoRounds(async () => {
        const { github, pr } = await world({
          runs: [fixerRun(1, 'a'.repeat(40))]
        });
        reviewed(github, pr.head.sha);
        expect(await address(github)).toEqual({
          result: 'dispatched',
          comments: 2
        });

        github.state.runs.push(fixerRun(2, pr.head.sha));
        pr.head.sha = 'c'.repeat(40);
        await seedQualityStatus(github, pr, 'success');
        reviewed(github, pr.head.sha);
        expect((await address(github)).result).toBe('already-addressed');
        expect(fixerDispatches(github)).toHaveLength(1);
      }));

    it('does not repeat a round on a commit it already started from', () =>
      // Every comment was skipped: no fix merged, so the head and its review are unchanged.
      twoRounds(async () => {
        const { github, pr } = await world();
        github.state.runs = [fixerRun(1, pr.head.sha)];
        reviewed(github, pr.head.sha);
        expect((await address(github)).result).toBe('already-addressed');
        expect(fixerDispatches(github)).toHaveLength(0);
      }));

    it('waits for Copilot to review the merged fix', () =>
      twoRounds(async () => {
        const { github } = await world({ runs: [fixerRun(1, 'a'.repeat(40))] });
        reviewed(github, 'a'.repeat(40));
        expect((await address(github)).result).toBe('already-addressed');
        github.state.requestedReviewers = { 20: [COPILOT] };
        expect((await address(github)).result).toBe('already-addressed');
        expect(fixerDispatches(github)).toHaveLength(0);
      }));
  });

  it('addresses the review again once after its stacked PR was superseded', async () => {
    const superseded = (number) =>
      makePR({
        number,
        branch: `review-fix/pr-20-${number}`,
        base: BRANCH,
        state: 'closed',
        labels: ['review-remediation', 'remediation-superseded']
      });
    const fixerRun = (id) =>
      makeRun({ id, workflow: review.REVIEW_FIXER, branch: BRANCH });
    const { github } = await world({ runs: [fixerRun(1)] });
    github.state.pulls.push(superseded(50));
    expect((await address(github)).result).toBe('dispatched');

    // The regenerated round counts: no third one.
    github.state.runs.push(fixerRun(2));
    await seedQualityStatus(github, github.pr(20), 'success');
    expect((await address(github)).result).toBe('already-addressed');
  });

  it('does not dispatch twice while the fixer is still running', async () => {
    const { github } = await world({
      runs: [
        makeAgentRun({ id: 1, workflow: review.REVIEW_FIXER, branch: BRANCH })
      ]
    });
    expect((await address(github)).result).toBe('already-addressed');
  });

  it('retries when the earlier run never reached the agent', async () => {
    const { github } = await world({
      runs: [
        makeRun({
          id: 1,
          workflow: review.REVIEW_FIXER,
          branch: BRANCH,
          conclusion: 'cancelled'
        })
      ]
    });
    expect((await address(github)).result).toBe('dispatched');
  });

  it('does nothing without open Copilot comments', async () => {
    const { github } = await world({ threads: [] });
    expect((await address(github)).result).toBe('no-comments');
    expect(github.state.dispatches).toEqual([]);
  });

  it('skips drafts, closed, forked and stacked PRs', async () => {
    for (const [patch, result] of [
      [{ draft: true }, 'draft'],
      [{ state: 'closed' }, 'not-open'],
      [
        {
          head: {
            ref: BRANCH,
            sha: 'f'.repeat(40),
            repo: { full_name: 'fork/demo' }
          }
        },
        'fork'
      ],
      [{ labels: [{ name: 'lint-remediation' }] }, 'stacked-pr']
    ]) {
      const { github } = await world();
      Object.assign(github.pr(20), patch);
      expect((await address(github)).result).toBe(result);
    }
  });
});

describe('review.cjs parseReviewDecisions', () => {
  it('reads one decision per comment id from the stacked PR body', () => {
    const body = [
      'Summary',
      '## Review decisions',
      '- applied 101: guard the empty list',
      '* Skipped #102 — out of scope',
      '- applied comment 103',
      '- applied 101: last one wins',
      'applied 104: not a list item'
    ].join('\n');
    expect(review.parseReviewDecisions(body)).toEqual([
      { decision: 'applied', commentId: 101, reason: 'last one wins' },
      { decision: 'skipped', commentId: 102, reason: 'out of scope' },
      { decision: 'applied', commentId: 103, reason: '' }
    ]);
    expect(review.parseReviewDecisions(undefined)).toEqual([]);
  });

  it('recognizes the Copilot reviewer under its REST and GraphQL logins', () => {
    for (const login of [COPILOT, `${COPILOT}[bot]`, 'Copilot']) {
      expect(review.isCopilot(login)).toBe(true);
    }
    expect(review.isCopilot('octocat')).toBe(false);
    expect(review.isCopilot('copilot-impersonator')).toBe(false);
  });
});

describe('review.cjs answerCopilotReview', () => {
  it('warns and leaves the threads alone when the PR lists no decisions', async () => {
    const { github } = await world();
    const core = createCore();
    const answered = await review.answerCopilotReview({
      github,
      context: createContext(),
      core,
      prNumber: 20,
      stacked: { number: 50, body: 'No decisions here.' },
      sha: 'a'.repeat(40)
    });
    expect(answered).toEqual([]);
    expect(core.warnings[0]).toContain('lists no review decisions');
    expect(github.state.reviewReplies).toBeUndefined();
  });
});

describe('review-intake.yml', () => {
  const wf = loadWorkflow('review-intake.yml');
  const script = getScript(
    'review-intake.yml',
    'intake',
    'Hand the review to the review-comments fixer'
  );

  it('runs when Copilot submits a review, or by hand', () => {
    expect(wf.on.pull_request_review.types).toEqual(['submitted']);
    expect(wf.on.workflow_dispatch.inputs.pr_number.required).toBe(true);
    expect(wf.jobs.intake.if).toContain(
      "contains(github.event.review.user.login, 'copilot')"
    );
    expect(wf.permissions).toMatchObject({
      actions: 'write',
      statuses: 'write'
    });
  });

  it('dispatches the review-comments fixer', async () => {
    const { github } = await world();
    const { core } = await runScript(script, {
      github,
      env: { PR_NUMBER: '20' }
    });
    expect(fixerDispatches(github)).toHaveLength(1);
    expect(core.summaryText).toContain('Result: dispatched (2 comment(s))');
  });
});

describe('review.cjs copilotReviewRequest', () => {
  const ask = (github) =>
    review.copilotReviewRequest({
      github,
      context: createContext(),
      prNumber: 20
    });
  const copilotReview = (submitted_at, state = 'COMMENTED') => ({
    user: { login: `${COPILOT}[bot]` },
    state,
    submitted_at
  });
  const reviewFix = (number, merged_at, labels = ['review-remediation']) => ({
    ...makePR({ number, branch: `review-fix/pr-20-${number}`, base: BRANCH }),
    state: 'closed',
    merged: Boolean(merged_at),
    merged_at,
    labels: labels.map((name) => ({ name }))
  });
  const T0 = '2025-01-01T10:00:00Z';
  const T1 = '2025-01-01T11:00:00Z';
  const T2 = '2025-01-01T12:00:00Z';

  it('requests the first review when Copilot never reviewed the PR', async () => {
    const { github } = await world();
    expect((await ask(github)).request).toBe('initial');
  });

  it('does not request while a Copilot review is pending', async () => {
    const { github } = await world({
      requestedReviewers: { 20: ['Copilot'] }
    });
    expect((await ask(github)).request).toBe('');
  });

  it('requires a fresh review after a push without replenishing the repair budget', async () => {
    const { github, pr } = await world({
      reviews: { 20: [copilotReview(T0)] }
    });
    github.state.reviews[20][0].commit_id = pr.head.sha;
    github.state.pulls.push(
      reviewFix(31, null),
      reviewFix(32, T1, ['lint-remediation'])
    );
    expect((await ask(github)).request).toBe('');
    pr.head.sha = 'b'.repeat(40);
    expect((await ask(github)).request).toBe('updated');
  });

  it('requests one confirmation review once every comment was applied', async () => {
    // The relay resolved every applied thread when the review fix merged.
    const { github } = await world({
      reviews: { 20: [copilotReview(T0)] },
      threads: [
        thread('T1', 9001, { isResolved: true }),
        thread('T2', 9002, { isResolved: true, isOutdated: true })
      ]
    });
    github.state.pulls.push({
      ...reviewFix(31, T1),
      merge_commit_sha: github.pr(20).head.sha
    });
    expect((await ask(github)).request).toBe('confirmation');
  });

  it('skips the confirmation review while a comment is still open', async () => {
    // A skipped comment stays open: Copilot would only repeat it, and not approve.
    const { github } = await world({
      reviews: { 20: [copilotReview(T0)] },
      threads: [
        thread('T1', 9001, { isResolved: true }),
        thread('T2', 9002, { isOutdated: true })
      ]
    });
    github.state.pulls.push({
      ...reviewFix(31, T1),
      merge_commit_sha: github.pr(20).head.sha
    });
    expect(await ask(github)).toMatchObject({
      request: '',
      reason: expect.stringContaining('1 Copilot comment(s) are still open')
    });
  });

  it('never requests a third review of an already reviewed head', async () => {
    const { github } = await world({
      reviews: { 20: [copilotReview(T0), copilotReview(T2, 'APPROVED')] }
    });
    github.state.pulls.push(reviewFix(31, T1));
    github.state.reviews[20][1].commit_id = github.pr(20).head.sha;
    expect(await ask(github)).toMatchObject({
      request: '',
      reason: expect.stringContaining('already reviewed this commit')
    });
  });

  it('leaves the confirmation review comments to the author', async () => {
    // The confirmation review's comments arrive through the intake: the fix round is used up.
    const { github } = await world({
      reviews: { 20: [copilotReview(T0), copilotReview(T2)] },
      runs: [makeRun({ id: 1, workflow: review.REVIEW_FIXER, branch: BRANCH })]
    });
    github.state.pulls.push(reviewFix(31, T1));
    expect((await address(github)).result).toBe('already-addressed');
    expect(fixerDispatches(github)).toHaveLength(0);
  });
});

describe('review.cjs awaitCopilotReview', () => {
  const copilotOn = (sha) => ({
    user: { login: `${COPILOT}[bot]` },
    state: 'COMMENTED',
    submitted_at: '2025-01-01T10:00:00Z',
    commit_id: sha
  });
  const wait = (github, pr, { onSleep, ...opts } = {}) => {
    const sleeps = [];
    return review
      .awaitCopilotReview({
        github,
        context: createContext(),
        core: createCore(),
        prNumber: 20,
        headSha: pr.head.sha,
        timeoutMs: 100000,
        intervalMs: 20000,
        sleep: async (ms) => {
          sleeps.push(ms);
          if (onSleep) onSleep(sleeps.length);
        },
        ...opts
      })
      .then((outcome) => ({ outcome, sleeps }));
  };

  it('hands the review to the fixer as soon as Copilot reviewed the head commit', async () => {
    const { github, pr } = await world();
    const { outcome, sleeps } = await wait(github, pr, {
      onSleep: (n) => {
        if (n === 2) github.state.reviews = { 20: [copilotOn(pr.head.sha)] };
      }
    });
    expect(outcome).toEqual({
      result: 'reviewed',
      address: 'dispatched',
      comments: 2
    });
    expect(sleeps).toEqual([20000, 20000]);
    expect(fixerDispatches(github)).toHaveLength(1);
  });

  it('dispatches nothing when the review has no open comments', async () => {
    const { github, pr } = await world({
      threads: [],
      reviews: { 20: [copilotOn('placeholder')] }
    });
    github.state.reviews[20][0].commit_id = pr.head.sha;
    const { outcome } = await wait(github, pr);
    expect(outcome).toEqual({
      result: 'reviewed',
      address: 'no-comments',
      comments: 0
    });
    expect(github.state.dispatches).toEqual([]);
  });

  it('ignores reviews of other commits and by other reviewers', async () => {
    const { github, pr } = await world({
      reviews: {
        20: [
          copilotOn('0'.repeat(40)),
          { ...copilotOn('placeholder'), user: { login: 'octocat' } }
        ]
      }
    });
    github.state.reviews[20][1].commit_id = pr.head.sha;
    const { outcome, sleeps } = await wait(github, pr);
    expect(outcome).toEqual({ result: 'timeout' });
    // 100 s at 20 s intervals: five checks, four waits in between.
    expect(sleeps).toHaveLength(4);
    expect(github.state.dispatches).toEqual([]);
  });

  it('stops when a new commit is pushed', async () => {
    const { github, pr } = await world();
    const { outcome } = await wait(github, pr, {
      onSleep: () => {
        github.state.pulls[0].head.sha = 'f'.repeat(40);
      }
    });
    expect(outcome).toEqual({ result: 'head-changed' });
    expect(github.state.dispatches).toEqual([]);
  });

  it('stops when the PR is closed', async () => {
    const { github, pr } = await world();
    const { outcome } = await wait(github, pr, {
      onSleep: () => {
        github.state.pulls[0].state = 'closed';
      }
    });
    expect(outcome).toEqual({ result: 'not-open' });
  });
});

describe('Copilot review wiring', () => {
  it('the review-request workflow checks the head and hands over earlier reviews', async () => {
    const text = readWorkflow('review-request.yml');
    expect(text).toContain(
      'COPILOT_REQUEST: ${{ steps.copilot.outputs.request }}'
    );
    expect(text).toContain('confirmation review');
    const wf = loadWorkflow('review-request.yml');
    expect(wf.permissions).toMatchObject({
      actions: 'write',
      statuses: 'write'
    });

    const { github } = await world();
    const { core } = await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Decide on a Copilot review'
      ),
      { github, env: { PR_NUMBER: '20', HEAD_SHA: github.pr(20).head.sha } }
    );
    expect(core.outputs.request).toBe('initial');
    const stale = await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Decide on a Copilot review'
      ),
      { github, env: { PR_NUMBER: '20', HEAD_SHA: 'previous' } }
    );
    expect(stale.core.failed).toHaveLength(1);
    expect(stale.core.outputs.request).toBeUndefined();

    await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Address an earlier Copilot review'
      ),
      { github, env: { PR_NUMBER: '20' } }
    );
    expect(fixerDispatches(github)).toHaveLength(1);
  });

  it('the review-request workflow waits for the requested Copilot review', async () => {
    const wf = loadWorkflow('review-request.yml');
    const steps = wf.jobs['review-request'].steps;
    const request = steps.find(
      (s) => s.name === 'Evaluate Quality Gates & Request Review'
    );
    expect(request.id).toBe('request');
    expect(request.run).toContain(
      'echo "copilot_requested=true" >> "$GITHUB_OUTPUT"'
    );
    const names = steps.map((s) => s.name);
    const waitStep = steps.find(
      (s) => s.name === 'Wait for the Copilot review'
    );
    expect(names.indexOf('Wait for the Copilot review')).toBeGreaterThan(
      names.indexOf('Address an earlier Copilot review')
    );
    expect(waitStep.if).toBe(
      "steps.request.outputs.copilot_requested == 'true'"
    );
    expect(waitStep['timeout-minutes']).toBeGreaterThan(10);

    const { github, pr } = await world();
    const { core, sleeps } = await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Wait for the Copilot review'
      ),
      {
        github,
        env: {
          PR_NUMBER: '20',
          HEAD_SHA: pr.head.sha,
          REVIEW_WAIT_MINUTES: '5'
        },
        onSleep: (ms, n) => {
          if (n === 3)
            github.state.reviews = {
              20: [
                {
                  user: { login: `${COPILOT}[bot]` },
                  state: 'COMMENTED',
                  submitted_at: '2025-01-01T10:00:00Z',
                  commit_id: pr.head.sha
                }
              ]
            };
        }
      }
    );
    expect(sleeps).toEqual([20000, 20000, 20000]);
    expect(fixerDispatches(github)).toHaveLength(1);
    expect(core.summaryText).toContain('hand-over: dispatched (2 comment(s))');
  });

  it('the review-request wait leaves a later review to the author', async () => {
    // Confirmation review: the automatic round is used up, so nothing goes to the fixer and
    // the next step schedules acceptance.
    const { github, pr } = await world({
      runs: [makeRun({ id: 1, workflow: review.REVIEW_FIXER, branch: BRANCH })]
    });
    github.state.reviews = {
      20: [
        {
          user: { login: `${COPILOT}[bot]` },
          state: 'COMMENTED',
          submitted_at: '2025-01-01T10:00:00Z',
          commit_id: pr.head.sha
        }
      ]
    };
    const { core, sleeps } = await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Wait for the Copilot review'
      ),
      {
        github,
        env: {
          PR_NUMBER: '20',
          HEAD_SHA: pr.head.sha,
          REVIEW_WAIT_MINUTES: '5'
        }
      }
    );
    expect(sleeps).toEqual([]);
    expect(fixerDispatches(github)).toHaveLength(0);
    expect(core.summaryText).toContain('hand-over: already-addressed');
  });

  it('the review-request wait hands over to the watchdog after the time limit', async () => {
    const { github, pr } = await world();
    const { core, sleeps } = await runScript(
      getScript(
        'review-request.yml',
        'review-request',
        'Wait for the Copilot review'
      ),
      {
        github,
        env: {
          PR_NUMBER: '20',
          HEAD_SHA: pr.head.sha,
          REVIEW_WAIT_MINUTES: '15'
        }
      }
    );
    // 15 minutes at 20 s intervals: 45 checks.
    expect(sleeps).toHaveLength(44);
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain(
      'the pr-quality watchdog hands it over later'
    );
  });

  it('the watchdog hands over Copilot reviews whose event was lost', async () => {
    const { github } = await world();
    const { core } = await runScript(
      getScript('verdict.yml', 'verdict', 'Publish pr-quality status'),
      {
        github,
        context: createContext({ eventName: 'schedule' }),
        env: {
          PR_NUMBER: '',
          GATE: '',
          GATE_RESULT: '',
          GATE_SHA: '',
          STALE_VERDICT_MINUTES: '30'
        }
      }
    );
    expect(fixerDispatches(github)).toHaveLength(1);
    expect(core.summaryText).toContain(
      '#20: handed 2 Copilot review comment(s) to the review-comments fixer'
    );
  });

  it('keeps pr-quality pending while the fixer works, even with every gate green', async () => {
    const { github, pr } = await world({
      quality: null,
      runs: [
        makeAgentRun({ id: 7, workflow: review.REVIEW_FIXER, branch: BRANCH })
      ]
    });
    for (const g of quality.GATES) {
      await quality.setGateStatus({
        github,
        context: createContext(),
        sha: pr.head.sha,
        gate: g.id,
        state: 'success',
        rev: quality.revision(pr),
        description: 'ok'
      });
    }
    const verdict = await quality.evaluateVerdict({
      github,
      context: createContext(),
      core: createCore(),
      prNumber: 20
    });
    expect(verdict.state).toBe('pending');
    expect(verdict.summary).toContain(
      'waiting for: fix-review-comments.lock.yml'
    );
    expect(
      github.state.dispatches.some(
        (d) => d.workflow_id === 'review-request.yml'
      )
    ).toBe(false);
  });
});
