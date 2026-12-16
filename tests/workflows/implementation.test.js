import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import {
  createContext,
  createCore,
  createGitHub,
  getScript,
  loadWorkflow,
  makePR,
  quality,
  runScript,
  seedQualityStatus
} from './helpers/harness.js';

const require = createRequire(import.meta.url);
const contract = require('../../.github/scripts/contract.cjs');
const acceptance = require('../../.github/scripts/acceptance.cjs');
const review = require('../../.github/scripts/review.cjs');
const readiness = require('../../.github/scripts/readiness.cjs');
const triage = require('../../.github/scripts/triage.cjs');
const { policy } = require('../../.github/scripts/factory.cjs');
const bot = { login: 'copilot-swe-agent[bot]' };
const label = { name: 'ready-for-agent' };
const assignment = 'issue-intake.yml';
const gate = 'gate-acceptance.lock.yml';
const repository = { nameWithOwner: 'octo/demo' };
const merged = { repository, merged: true, baseRefName: 'main' };
const prerequisite = (number, closer) => ({
  id: `I_${number}`,
  number,
  repository,
  state: closer ? 'CLOSED' : 'OPEN',
  stateReason: closer ? 'COMPLETED' : null,
  timelineItems: { nodes: closer ? [{ closer }] : [] }
});
const body = `### Problem
Players cannot interrupt a run.
### Scope
Change the game clock and controls, not scoring.
### Expected outcome
The user can pause.
### Acceptance criteria
- [ ] AC1: The clock stops.
- [ ] AC2: Resuming keeps the score.
### Context
- Not an acceptance criterion.`;

function intake(dependencies = []) {
  const issue = {
    number: 12,
    title: 'Pause the game',
    state: 'open',
    labels: [label, { name: 'feat' }],
    assignees: [{ login: 'dev' }],
    body
  };
  const context = createContext({
    eventName: 'issues',
    payload: {
      action: 'labeled',
      sender: { login: 'maintainer', type: 'User' },
      issue: structuredClone(issue),
      label
    }
  });
  const github = createGitHub();
  const graph = {
    subIssuesSummary: { total: 0 },
    issueDependenciesSummary: { totalBlockedBy: dependencies.length },
    blockedBy: { nodes: dependencies },
    timelineItems: {
      nodes: [
        {
          id: 'L_12',
          label,
          actor: { __typename: 'User', login: 'maintainer' }
        }
      ]
    }
  };
  github.graphql = async () => ({ repository: { issue: graph } });
  github.rest.repos.getCollaboratorPermissionLevel = vi
    .fn()
    .mockResolvedValue({ data: { permission: 'write' } });
  github.rest.issues.get = async () => ({ data: issue });
  github.request = vi.fn().mockResolvedValue({
    data: { assignees: [...issue.assignees, bot] }
  });
  return { github, context, issue, graph, core: createCore() };
}

describe('repository readiness', () => {
  it('distinguishes hidden settings from absent rules and disabled workflows', () => {
    const rows = readiness.assess({
      workflows: [gate],
      deployed: [
        { path: `.github/workflows/${gate}`, state: 'disabled_manually' }
      ],
      rules: [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'pr-quality' }] }
        }
      ],
      classic: {},
      token: undefined
    });
    const states = Object.fromEntries(rows.map((r) => [r.name, r.state]));
    expect(states).toMatchObject({
      'Active workflows': 'Missing',
      'Assignment secret name': 'Unknown',
      'Required: pr-quality': 'Ready',
      'Required: gate/acceptance': 'Missing',
      'Required: gate/security': 'Missing',
      'Human approval rule': 'Missing'
    });
  });
});

const assessment = {
  type: 'feat',
  app: 'demo',
  areas: ['gameplay'],
  priority: 'P3',
  severity: 'n/a',
  risk: 'medium',
  complexity: 'medium',
  readiness: 'ready',
  confidence: 'high',
  complete: true,
  duplicate: false,
  summary: 'Scope and observable outcomes are clear.'
};

function request() {
  const env = intake();
  const { github, context, graph, issue } = env;
  Object.assign(issue, {
    user: { login: 'author', type: 'User' },
    labels: [],
    assignees: [],
    updated_at: '2026-01-01T01:00:00Z',
    body: `In apps/demo.\n${body}`
  });
  Object.assign(context.payload, {
    action: 'opened',
    sender: issue.user,
    issue,
    label: undefined
  });
  graph.closedByPullRequestsReferences = { nodes: [] };
  graph.timelineItems.nodes = [];
  github.rest.issues.get = async () => ({ data: structuredClone(issue) });
  github.rest.repos.getContent = async () => ({
    data: [{ type: 'dir', name: 'demo' }]
  });
  const { addLabels, removeLabel } = github.rest.issues;
  github.rest.issues.addLabels = async (params) => {
    if (params.issue_number !== issue.number) return addLabels(params);
    const { labels } = params;
    for (const name of labels) {
      issue.labels.push({ name });
      graph.timelineItems.nodes.push({
        id: `added-${name}`,
        label: { name },
        actor: { __typename: 'Bot', login: 'github-actions' }
      });
    }
  };
  github.rest.issues.removeLabel = async (params) => {
    if (params.issue_number !== issue.number) return removeLabel(params);
    const { name } = params;
    issue.labels = issue.labels.filter((l) => l.name !== name);
  };
  const publish = async (changes = {}, actor = 'github-actions[bot]') => {
    const { inputs } = github.state.dispatches.at(-1);
    return triage.publish({
      ...env,
      context: { ...createContext({ payload: { inputs } }), actor },
      result: JSON.stringify({
        items: [
          {
            type: 'noop',
            message: JSON.stringify({ ...assessment, ...changes })
          }
        ]
      })
    });
  };
  return { ...env, publish };
}

describe('policy authorization', () => {
  it.each([
    ['SEV1', 'approval'],
    ['SEV2', 'approval'],
    ['unknown', 'automatic'],
    ['SEV3', 'automatic'],
    ['SEV4', 'automatic']
  ])(
    'routes a complete low-priority bug with impact %s to %s',
    async (severity, expected) => {
      const env = request();
      env.issue.labels.push({ name: 'bug' });
      env.issue.body = `### Steps to reproduce
Pause a running game in apps/demo.
### Actual behavior
The clock continues.
${body}`;
      await triage.route(env);
      await env.publish({ type: 'bug', severity });
      expect(contract.isReady(env.issue)).toBe(expected === 'automatic');
      if (expected === 'approval')
        expect(contract.blockers(env.issue)).toContain('needs-approval');
    }
  );

  it.each([
    ['Only change how the clock is drawn.', true],
    ['Also change access control for saved scores.', false]
  ])(
    'routes unknown descriptors by actual scope: %s',
    async (scope, eligible) => {
      const env = request();
      env.issue.labels.push({ name: 'bug' });
      env.issue.body = env.issue.body.replace(
        'Change the game clock and controls, not scoring.',
        scope
      );
      env.issue.body +=
        '\n## Steps to reproduce\nPause a game.\n## Actual behavior\nThe displayed clock keeps moving.';
      const report = {
        type: 'bug',
        severity: 'unknown',
        areas: ['unknown'],
        complexity: 'small',
        risk: 'low'
      };
      await triage.route(env);
      await env.publish(report);
      const [notice] = env.github.comments(12);
      expect(notice).toContain('Severity: unknown');
      expect(notice).toContain('Areas: `unknown`');
      expect(contract.isReady(env.issue)).toBe(eligible);
      expect(
        env.github.state.dispatches.some((d) => d.workflow_id === assignment)
      ).toBe(eligible);
      if (!eligible) {
        expect(notice).toContain('protected topic: `access-control`');
        expect(notice).toContain('keep `bug`, remove `needs-approval`');
      }
    }
  );

  it.each([
    { type: 'question' },
    { type: 'investigation' },
    { readiness: 'non-implementation' },
    { duplicate: true }
  ])(
    'does not send non-actionable work to implementation: %j',
    async (assessment) => {
      const env = request();
      await triage.route(env);
      await env.publish(assessment);
      expect(contract.isReady(env.issue)).toBe(false);
      expect(env.github.state.dispatches.map((d) => d.workflow_id)).toEqual([
        'issue-triage.lock.yml'
      ]);
    }
  );

  it.each([
    ['docs', 'Audience', 'Players learning the controls'],
    ['refactor', 'Behavior to preserve', 'Scoring stays unchanged']
  ])(
    'requires %s details even when AI reports ready',
    async (type, field, value) => {
      const env = request();
      env.issue.body += `\n## ${field}\n_No response_`;
      await triage.route(env);
      await env.publish({ type });
      expect(contract.blockers(env.issue)).toEqual(['needs-info']);
      expect(env.github.comments(12)[0]).toContain(field);
      env.issue.body = env.issue.body.replace('_No response_', value);
      await triage.route(env);
      await env.publish({ type });
      expect(contract.isReady(env.issue)).toBe(true);
      await contract.approve({ ...env, context: createContext(), number: 12 });
      expect(env.core.outputs.assign).toBe('true');
    }
  );

  it('preserves comparison operators in a published answer without interpreting markup', async () => {
    const env = request();
    await triage.route(env);
    await env.publish({
      type: 'question',
      summary: 'Inside when x >= left && x <= right. Treat <b> as text.'
    });
    expect(env.github.comments(12)[0]).toContain(
      'Inside when x &gt;= left &amp;&amp; x &lt;= right. Treat &lt;b&gt; as text.'
    );
  });

  it('requires a label before authorization with automatic classification off', () => {
    const { issue } = request();
    const config = structuredClone(policy);
    config.intake['auto-classify'] = false;
    expect(triage.decision(issue, assessment, config).next).toBe('approval');
    issue.labels.push({ name: 'feat' });
    expect(triage.decision(issue, assessment, config).next).toBe('automatic');
    issue.labels.push({ name: 'investigation' });
    expect(triage.decision(issue, assessment, config).next).toBe('stop');
  });

  it('escalates a conflicting human classification instead of authorizing a different type', async () => {
    const env = request();
    env.issue.labels.push({ name: 'bug' });
    env.issue.body +=
      '\n## Steps to reproduce\nPause during play.\n## Actual behavior\nThe clock continues.';
    await triage.route(env);
    await env.publish({ type: 'docs' });
    expect(env.issue.labels.map((l) => l.name)).toEqual([
      'bug',
      'needs-approval'
    ]);
    expect(env.github.comments(12)[0]).toContain(
      '**Assessed work type:** `docs`'
    );
    expect(env.github.comments(12)[0]).toContain('**Next:** Maintainer:');
    expect(env.github.comments(12)[0]).toContain(
      'existing work type (`bug`) conflicts'
    );
    expect(env.github.comments(12)[0]).toContain(
      'choose exactly one implementation label'
    );
    expect(env.github.state.dispatches).toHaveLength(1);
  });

  it('clarifies an incomplete typed form without AI and reuses its comment after an edit', async () => {
    const env = request();
    const { issue, github, context } = env;
    issue.labels.push({ name: 'refactor' });
    await triage.route(env);
    await triage.route(env);
    expect(github.state.dispatches).toEqual([]);
    expect(github.comments(12)).toHaveLength(1);
    expect(github.comments(12)[0]).toContain('Behavior to preserve');
    expect(contract.blockers(issue)).toEqual(['needs-info']);
    Object.assign(context.payload, {
      action: 'edited',
      changes: { body: { from: issue.body } }
    });
    issue.body += '\n## Behavior to preserve\nKeep scoring unchanged.';
    await triage.route(env);
    await env.publish({ type: 'refactor' });
    expect(github.comments(12)).toHaveLength(2);
    expect(github.comments(12)[0]).not.toContain('Complete these sections');
    expect(contract.blockers(issue)).toEqual([]);
    expect(contract.isReady(issue)).toBe(true);
  });

  it('labels the engineering form Kind and requires a perf measurement without AI', async () => {
    const env = request();
    env.issue.body = `${env.issue.body}\n### Kind\nperf\n### Behavior to preserve\nScoring.`;
    await triage.route(env);
    expect(env.issue.labels.map((l) => l.name)).toEqual(['perf', 'needs-info']);
    expect(env.github.comments(12)[0]).toContain('Current measurement');
    expect(env.github.state.dispatches).toEqual([]);
  });

  it('adds a descriptive ui label without blocking authorization', async () => {
    const env = request();
    await triage.route(env);
    await env.publish({ areas: ['ui', 'gameplay'] });
    expect(env.issue.labels.map((l) => l.name)).toContain('ui');
    expect(contract.isReady(env.issue)).toBe(true);
  });

  it.each(['duplicate', 'invalid', 'wontfix'])(
    'honors the explicit %s disposition without dispatching a triage agent',
    async (disposition) => {
      const env = request();
      env.issue.labels.push({ name: disposition });
      await triage.route(env);
      await triage.route(env);
      expect(env.github.state.dispatches).toEqual([]);
      expect(env.github.comments(12)).toHaveLength(1);
      expect(env.github.comments(12)[0]).toContain(`\`${disposition}\``);
      expect(env.issue.labels).toEqual([{ name: disposition }]);
    }
  );

  it('does not grant automatic approval from quoted criteria in a code example', async () => {
    const env = request();
    env.issue.body = `In apps/demo, discuss this example:\n\`\`\`md\n${body}\n\`\`\``;
    await triage.route(env);
    await env.publish();
    expect(contract.blockers(env.issue)).toEqual(['needs-info']);
    expect(env.github.state.dispatches).toHaveLength(1);
  });

  it('honors the intake switches independently without disabling lifecycle routing', async () => {
    const env = request();
    const saved = { ...policy.intake };
    try {
      policy.intake['auto-triage'] = false;
      await triage.route(env);
      expect(env.github.state.dispatches).toEqual([]);
      policy.intake['auto-triage'] = true;
      policy.intake['auto-classify'] = false;
      await triage.route(env);
      await env.publish({ complete: false });
      expect(env.issue.labels).toEqual([{ name: 'needs-info' }]);
      policy.intake['conversational-clarification'] = false;
      env.context.eventName = 'issue_comment';
      env.context.payload.action = 'created';
      await triage.route(env);
      expect(env.github.state.dispatches).toHaveLength(1);
    } finally {
      Object.assign(policy.intake, saved);
    }
  });

  it('routes one assessment, records medium work and rechecks author access before native assignment', async () => {
    const env = request();
    const { github, issue, core } = env;
    await triage.route(env);
    await env.publish();
    expect(github.state.dispatches.map((d) => d.workflow_id)).toEqual([
      'issue-triage.lock.yml',
      assignment
    ]);
    expect(issue.labels).toEqual([{ name: 'feat' }, label]);
    expect(github.comments(12)[1]).toContain(policy.hash);
    const resume = {
      ...env,
      context: { ...createContext(), actor: 'github-actions[bot]' },
      number: 12
    };
    await contract.approve(resume);
    expect(core.outputs.assign).toBe('true');
    const approved = { ...resume, hash: core.outputs.hash };
    github.rest.repos.getCollaboratorPermissionLevel.mockResolvedValueOnce({
      data: { permission: 'read' }
    });
    await expect(contract.assign(approved)).rejects.toThrow(
      'Ownership changed'
    );
    expect(github.request).not.toHaveBeenCalled();
    await contract.assign(approved);
    expect(github.request).toHaveBeenCalledOnce();
    const replay = createCore();
    await contract.approve({ ...resume, core: replay });
    expect(replay.outputs.assign).toBeUndefined();
    github.state.comments[1].user.login = 'someone-else';
    await expect(contract.approve(resume)).rejects.toThrow('Approval missing');
  });

  it.each(['body', 'dependency', 'policy'])(
    'rejects a stale %s snapshot and an unauthenticated dispatch',
    async (change) => {
      const env = request();
      await triage.route(env);
      await expect(env.publish({}, 'author')).rejects.toThrow('Untrusted');
      if (change === 'body') env.issue.body += 'more work';
      if (change === 'dependency')
        env.graph.blockedBy.nodes.push(prerequisite(1));
      if (change === 'policy')
        env.github.state.dispatches[0].inputs.snapshot = 'stale';
      await env.publish();
      expect(env.github.comments(12)).toEqual([]);
      expect(env.issue.labels).toEqual([]);
    }
  );

  it('asks for clarification once, ignores outsiders and waits for the body edit', async () => {
    const env = request();
    const { context, issue, github } = env;
    await triage.route(env);
    await env.publish({ complete: false });
    expect(contract.blockers(issue)).toEqual(['needs-info']);
    context.eventName = 'issue_comment';
    Object.assign(context.payload, {
      action: 'created',
      sender: { login: 'other', type: 'User' }
    });
    await triage.route(env);
    expect(github.state.dispatches).toHaveLength(1);
    context.payload.sender = issue.user;
    await triage.route(env);
    await env.publish();
    expect(contract.isReady(issue)).toBe(false);
    context.eventName = 'issues';
    Object.assign(context.payload, {
      action: 'edited',
      changes: { body: { from: issue.body } }
    });
    issue.body += '\nClarified by the author.';
    await triage.route(env);
    await env.publish();
    expect(contract.blockers(issue)).toEqual([]);
    expect(contract.isReady(issue)).toBe(true);
    expect(github.comments(12)).toHaveLength(2);
  });

  it.each([
    ['outsider', 'trusted-author policy'],
    ['maintainer blocker', 'existing `needs-planning` hold'],
    ['revoked', 'previous authorization label event'],
    ['other editor', 'Someone other than the issue author edited']
  ])('preserves a human decision for %s', async (reason, explanation) => {
    const env = request();
    if (reason === 'outsider')
      env.github.rest.repos.getCollaboratorPermissionLevel.mockResolvedValue({
        data: { permission: 'read' }
      });
    if (reason === 'maintainer blocker')
      env.issue.labels.push({ name: 'needs-planning' });
    if (reason === 'revoked')
      env.graph.timelineItems.nodes.push({ id: 'removed', label });
    if (reason === 'other editor') env.graph.editor = { login: 'other' };
    await triage.route(env);
    await env.publish();
    expect(contract.isReady(env.issue)).toBe(false);
    expect(contract.blockers(env.issue)).toContain('needs-approval');
    expect(env.github.comments(12)[0]).toContain(explanation);
    if (reason === 'maintainer blocker')
      expect(contract.blockers(env.issue)).toContain('needs-planning');
    expect(env.github.state.dispatches).toHaveLength(1);
  });

  it('does not start triage for assigned work, tracking parents or an open implementation', async () => {
    const env = request();
    env.issue.assignees = [bot];
    await triage.route(env);
    env.issue.assignees = [];
    env.graph.subIssuesSummary.total = 1;
    await triage.route(env);
    env.graph.subIssuesSummary.total = 0;
    env.graph.closedByPullRequestsReferences.nodes.push({ number: 42 });
    await triage.route(env);
    expect(env.github.state.dispatches).toEqual([]);
  });

  it('keeps modes, allowlists, scope and risk independent of the model recommendation', () => {
    const { issue } = request();
    const config = structuredClone(policy);
    const decide = (overrides) =>
      triage.decision(issue, { ...assessment, ...overrides }, config).next;
    const small = { risk: 'low', complexity: 'small' };
    config.factory.autonomy = 'assisted';
    expect(decide(small)).toBe('approval');
    config.factory.autonomy = 'selective';
    expect(decide(small)).toBe('automatic');
    expect(decide({})).toBe('approval');
    config.factory.autonomy = 'autonomous';
    expect(decide({})).toBe('automatic');
    expect(decide({ duplicate: true })).toBe('stop');
    expect(decide({ complexity: 'large' })).toBe('planning');
    for (const changes of [
      { risk: 'high' },
      { risk: 'unknown', areas: ['unknown'] },
      { areas: ['unknown', 'payments'] },
      { complete: false, readiness: 'approval' },
      { priority: 'P1' },
      { confidence: 'low' },
      { app: 'other' }
    ]) {
      expect(decide(changes)).toBe('approval');
    }
    config.delegation.risk = ['low'];
    expect(decide({})).toBe('approval');
    issue.body = `<!-- apps/demo -->\n${body}`;
    expect(decide(small)).toBe('approval');
    issue.body = `In apps/demo.\n${body}`;
    issue.body += '\nAlso change apps/other.';
    expect(decide(small)).toBe('approval');
    issue.body = 'In apps/demo, make a change.';
    expect(decide(small)).toBe('clarification');
  });
});

describe('ready-for-agent handoff', () => {
  it.each([
    [['bug'], body, 'Steps to reproduce, Actual behavior'],
    [['feat'], body.replace('The clock stops.', 'TODO'), 'Acceptance criteria'],
    [
      ['feat'],
      body.replace('The user can pause.', '<!-- hidden -->'),
      'Expected outcome'
    ],
    [
      ['refactor'],
      `${body}\n\`\`\`\n## Behavior to preserve\nClock\n\`\`\``,
      'Behavior to preserve'
    ],
    [['docs'], `${body}\n## Audience\nTBD`, 'Audience'],
    [['feat'], `${body}\n## Scope\nExtra work`, 'Scope'],
    [['feat', 'bug'], body, 'conflicting classification'],
    [['investigation'], body, 'implementation label'],
    [[], body, 'implementation label']
  ])('blocks invalid manual approval: %j (%#)', async (types, text, reason) => {
    const env = intake();
    env.issue.labels = [label, ...types.map((name) => ({ name }))];
    env.issue.body = text;
    env.context.payload.issue = structuredClone(env.issue);
    await expect(contract.approve(env)).rejects.toThrow(reason);
    expect(env.github.comments(12)).toEqual([]);
    expect(env.core.outputs.assign).toBeUndefined();
  });

  it('expires consent after reclassification even when both contracts are complete', async () => {
    const env = intake();
    env.issue.body += '\n## Audience\nPlayers';
    env.context.payload.issue = structuredClone(env.issue);
    await contract.approve(env);
    env.issue.labels[1].name = 'docs';
    await expect(
      contract.assign({
        ...env,
        context: createContext(),
        number: 12,
        hash: env.core.outputs.hash
      })
    ).rejects.toThrow('changed before assignment');
    expect(env.github.request).not.toHaveBeenCalled();
  });

  it('recovers a missed completion only for an unchanged, recorded wait', async () => {
    const env = intake([prerequisite(1)]);
    const { github, graph, issue } = env;
    github.state.issues = [issue];
    await contract.approve(env);
    await contract.resumeWaiting(env);
    expect(github.state.dispatches).toEqual([]);
    graph.blockedBy.nodes[0] = prerequisite(1, merged);
    await contract.resumeWaiting(env);
    expect(github.state.dispatches).toEqual([
      expect.objectContaining({
        workflow_id: assignment,
        ref: 'main',
        inputs: { issue_number: '12' }
      })
    ]);
    const resume = { ...env, context: createContext(), number: 12 };
    await contract.approve(resume);
    expect(env.core.outputs.assign).toBe('true');
    await contract.resumeWaiting(env);
    expect(github.state.dispatches).toHaveLength(1);
    issue.title = 'Different requirement';
    await expect(contract.approve(resume)).rejects.toThrow('Approval missing');
    expect(github.comments(12)).toHaveLength(1);
  });

  it('does not treat dependency removal or manual dispatch as new approval', async () => {
    const env = intake([prerequisite(1)]);
    await expect(
      contract.approve({ ...env, context: createContext(), number: 12 })
    ).rejects.toThrow('Approval missing');
    await contract.approve(env);
    env.github.state.issues = [env.issue];
    env.graph.blockedBy.nodes = [];
    env.graph.issueDependenciesSummary.totalBlockedBy = 0;
    await contract.resumeWaiting(env);
    expect(env.github.comments(12)[0]).toContain('Approval expired');
    expect(env.github.state.dispatches).toEqual([]);
  });

  it('rechecks only open, authorized same-repository dependents without Copilot', async () => {
    const { github, context, issue } = intake();
    context.payload.action = 'closed';
    context.payload.issue = {
      number: 9,
      repository_url: 'repo',
      state_reason: 'completed',
      labels: []
    };
    const candidate = { ...issue, repository_url: 'repo' };
    github.paginate = vi
      .fn()
      .mockResolvedValue([
        candidate,
        { ...candidate, number: 13, labels: [] },
        { ...candidate, number: 14, state: 'closed' },
        { ...candidate, number: 15, assignees: [bot] },
        { ...candidate, number: 16, repository_url: 'other' }
      ]);
    const { result } = await runScript(
      getScript(assignment, 'targets', 'Route the issue or recheck approval'),
      { github, context }
    );
    expect(result).toEqual([12]);
    expect(github.paginate).toHaveBeenCalledWith(
      expect.stringContaining('/dependencies/blocking'),
      expect.objectContaining({ issue_number: 9 })
    );
  });

  it('records the approved contract and adds Copilot without replacing a human', async () => {
    const env = intake();
    const { github, core } = env;
    for (const step of loadWorkflow(assignment).jobs.assign.steps.filter(
      (s) => s.with?.script
    )) {
      await runScript(step.with.script, {
        ...env,
        env: {
          ISSUE_NUMBER: 12,
          APPROVED_HASH: core.outputs.hash,
          OUTCOME: 'success'
        }
      });
      if (step.id === 'assignment') env.issue.assignees.push(bot);
    }
    expect(core.outputs.assign).toBe('true');
    expect(github.comments(12)[0]).toContain(core.outputs.hash);
    expect(github.comments(12)).toHaveLength(1);
    expect(github.comments(12)[0]).toContain('Copilot assigned');
    expect(github.request).toHaveBeenCalledWith(
      'POST /repos/{owner}/{repo}/issues/{issue_number}/assignees',
      expect.objectContaining({
        issue_number: 12,
        assignees: [bot.login],
        agent_assignment: expect.objectContaining({
          target_repo: 'octo/demo',
          base_branch: 'main',
          custom_instructions: expect.stringContaining('Closes #12')
        })
      })
    );
  });

  it('refuses an unauthorized label before recording any approval', async () => {
    const env = intake();
    env.github.rest.repos.getCollaboratorPermissionLevel.mockResolvedValue({
      data: { permission: 'triage' }
    });
    await expect(contract.approve(env)).rejects.toThrow('write access');
    expect(env.github.comments(12)).toEqual([]);
    expect(env.core.outputs.assign).toBeUndefined();
  });

  it.each([{ state: 'closed' }, { labels: [] }, { assignees: [bot] }])(
    'does not dispatch stale or duplicate assignments: %j',
    async (change) => {
      const env = intake();
      await contract.approve(env);
      Object.assign(env.issue, change);
      await contract.assign({ ...env, hash: env.core.outputs.hash });
      expect(env.github.request).not.toHaveBeenCalled();
    }
  );

  it('detects a body edit during handoff and a silently ignored assignment', async () => {
    const env = intake();
    await contract.approve(env);
    env.issue.body += 'changed';
    const approved = { ...env, hash: env.core.outputs.hash };
    await expect(contract.assign(approved)).rejects.toThrow('changed');
    env.issue.body = body;
    env.github.request.mockResolvedValue({ data: env.issue });
    await expect(contract.assign(approved)).rejects.toThrow('did not assign');
  });

  it('resumes prior consent only after the final prerequisite merges', async () => {
    const deps = [prerequisite(1), prerequisite(2)];
    const env = intake(deps);
    await contract.approve(env);
    expect(env.core.outputs.assign).toBeUndefined();
    expect(env.github.comments(12)[0]).toContain('#1, #2');
    env.github.state.comments[0].user = { login: 'github-actions[bot]' };
    const resume = { ...env, number: 12 };
    env.context.payload.action = 'closed';
    env.context.payload.sender = { type: 'Bot', login: 'merger' };
    for (const number of [1, 2]) {
      env.context.payload.issue = { number };
      deps[number - 1] = prerequisite(number, merged);
      await contract.approve(resume);
      if (number === 1) expect(env.core.outputs.assign).toBeUndefined();
    }
    expect(env.core.outputs.assign).toBe('true');
    await contract.assign({ ...resume, hash: env.core.outputs.hash });
    expect(env.github.request.mock.calls[0][1].issue_number).toBe(12);
    expect(env.github.comments(12)).toHaveLength(1);
  });

  it.each([
    { ...prerequisite(1), state: 'CLOSED', stateReason: 'COMPLETED' },
    { ...prerequisite(1, merged), stateReason: 'NOT_PLANNED' },
    prerequisite(1, { ...merged, baseRefName: 'staging' }),
    prerequisite(1, { ...merged, merged: false })
  ])('does not mistake a closure for delivery: %#', async (dep) => {
    const env = intake([dep]);
    await contract.approve(env);
    expect(env.core.outputs.assign).toBeUndefined();
    expect(env.core.notices[0]).toContain('#1');
  });

  it('blocks tracking parents and incomplete dependency visibility', async () => {
    const env = intake();
    env.graph.subIssuesSummary.total = 1;
    await expect(contract.approve(env)).rejects.toThrow('Tracking parents');
    env.graph.subIssuesSummary.total = 0;
    env.graph.issueDependenciesSummary.totalBlockedBy = 1;
    await expect(contract.approve(env)).rejects.toThrow('every prerequisite');
    expect(env.github.comments(12)).toEqual([]);
  });

  it('cannot reuse consent after relabeling or removing a prerequisite', async () => {
    const env = intake([prerequisite(1)]);
    await contract.approve(env);
    env.github.state.comments[0].user = { login: 'github-actions[bot]' };
    env.context.payload.action = 'closed';
    env.graph.timelineItems.nodes[0].id = 'new-event';
    await expect(contract.approve(env)).rejects.toThrow('Approval missing');
    env.graph.timelineItems.nodes[0].id = 'L_12';
    env.graph.blockedBy.nodes = [];
    env.graph.issueDependenciesSummary.totalBlockedBy = 0;
    await expect(contract.approve(env)).rejects.toThrow('Approval missing');
    env.context.payload.action = 'labeled';
    await expect(contract.approve({ ...env, attempt: 2 })).rejects.toThrow(
      'Approval missing'
    );
    expect(env.github.comments(12)).toHaveLength(1);
  });

  it('rechecks delivery immediately before assignment', async () => {
    const env = intake([prerequisite(1, merged)]);
    await contract.approve(env);
    env.graph.blockedBy.nodes[0] = prerequisite(1);
    await expect(
      contract.assign({ ...env, hash: env.core.outputs.hash })
    ).rejects.toThrow('dependency state changed');
    expect(env.github.request).not.toHaveBeenCalled();
  });

  it('rejects unresolved blockers, duplicate IDs and mixed untracked criteria', async () => {
    const env = intake();
    env.issue.labels.push({ name: 'needs-info' });
    await expect(contract.approve(env)).rejects.toThrow('needs-info');
    expect(contract.criteria(body.replace('AC2:', 'AC1:'))).toEqual([]);
    expect(contract.criteria(body.replace('AC1:', ''))).toEqual([]);
    expect(contract.criteria(body.replaceAll('###', '##'))).toEqual([
      'AC1',
      'AC2'
    ]);
  });
});

async function delivery({ automatic = false, scope } = {}) {
  const { issue, core, graph } = intake();
  if (scope)
    issue.body = issue.body.replace(
      'Change the game clock and controls, not scoring.',
      scope
    );
  if (automatic) {
    issue.user = { login: 'author', type: 'User' };
    graph.timelineItems.nodes[0].actor = {
      __typename: 'Bot',
      login: 'github-actions'
    };
  }
  const pr = makePR({
    number: 42,
    body: 'Closes #12',
    branch: 'copilot/add-pause'
  });
  pr.user = bot;
  pr.head.repo = { full_name: 'octo/demo' };
  const github = createGitHub({ pulls: [pr] });
  const context = createContext();
  const links = {
    nodes: [{ number: 12, repository: { nameWithOwner: 'octo/demo' } }],
    pageInfo: { hasNextPage: false }
  };
  github.graphql = async () => ({
    repository: {
      issue: graph,
      pullRequest: { closingIssuesReferences: links }
    }
  });
  github.rest.issues.get = async () => ({ data: issue });
  github.state.comments.push({
    id: 99,
    user: { login: 'github-actions[bot]' },
    body: `<!-- forgeflow:approved:${(await contract.eligibility({ github, context, issue })).hash} -->`,
    issue_number: 12
  });
  github.state.reviews = {
    42: [
      {
        user: { login: 'copilot-pull-request-reviewer[bot]' },
        commit_id: pr.head.sha
      }
    ]
  };
  await seedQualityStatus(github, pr, 'success');
  const args = { github, context, core, prNumber: 42, headSha: pr.head.sha };
  const state = () =>
    github.state.statuses[pr.head.sha].find(
      (s) => s.context === 'gate/acceptance'
    )?.state;
  const start = async () => {
    await acceptance.schedule(args);
    context.payload.inputs = github.state.dispatches[0]?.inputs;
  };
  return { args, start, issue, state, links, graph, pr: github.pr(42) };
}

const report = (second = 'passed', scope = 'passed', protectedAreas = []) =>
  JSON.stringify({
    items: [
      {
        type: 'noop',
        message: JSON.stringify([
          {
            id: 'AC1',
            state: 'passed',
            evidence: 'Clock unchanged in tick test'
          },
          {
            id: 'AC2',
            state: second,
            evidence: 'Resume score observed in browser'
          },
          {
            id: 'Scope',
            state: scope,
            protectedAreas,
            evidence: protectedAreas?.length
              ? 'scores.js changes who can read saved scores'
              : 'Timer diff reviewed'
          },
          { id: 'Maintainability', state: 'passed', evidence: 'Reuses timer' },
          { id: 'Review guide', state: 'passed', evidence: 'Inspect timer.js' }
        ])
      }
    ],
    errors: []
  });

describe('independent acceptance', () => {
  const begin = getScript(
    'gate-security.yml',
    'detect-environment',
    'Resolve PR context'
  );
  const finish = getScript(
    'gate-security.yml',
    'security-status',
    'Record gate result'
  );
  const securityEnv = (outputs) => ({
    PR_NUMBER: '42',
    HEAD_SHA: outputs.head_sha,
    BASE_SHA: outputs.base_sha,
    ACCEPTANCE_ID: outputs.acceptance_id,
    GATE_RESULT: 'success'
  });

  it('carries one real policy approval through assignment, engineering, review, acceptance and final security', async () => {
    const env = request();
    const { github, issue, graph, core } = env;
    await triage.route(env);
    await env.publish();
    const context = { ...createContext(), actor: 'github-actions[bot]' };
    const args = { github, core, context, number: issue.number };
    await contract.approve(args);
    await contract.assign({ ...args, hash: core.outputs.hash });
    expect(github.request).toHaveBeenCalledOnce();
    issue.assignees = [bot];
    const pr = makePR({
      number: 42,
      branch: 'copilot/pause',
      body: '## Summary\nPause the clock without losing score.\n## Linked issue\nCloses #12\n## Acceptance evidence\nAC1: Tested clock\nAC2: Verified score\n## Verification\nPause and resume tests passed.'
    });
    pr.head.repo = { full_name: 'octo/demo' };
    pr.base.sha = 'a'.repeat(40);
    pr.user = { login: 'requester' };
    pr.commits = pr.changed_files = 1;
    github.state.pulls.push(pr);
    graph.closedByPullRequestsReferences.nodes.push({ number: pr.number });
    github.graphql = async () => ({
      repository: {
        issue: graph,
        pullRequest: {
          reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
          closingIssuesReferences: {
            nodes: [{ number: issue.number, repository }],
            pageInfo: { hasNextPage: false }
          }
        }
      }
    });
    github.rest.issues.listEventsForTimeline = async () => ({
      data: [
        {
          event: 'copilot_work_started',
          performed_via_github_app: { slug: 'copilot-swe-agent' }
        }
      ]
    });
    github.rest.pulls.listCommits = async () => ({
      data: [{ sha: pr.head.sha, commit: { message: 'feat: pause the clock' } }]
    });
    github.rest.pulls.listFiles = async () => ({
      data: [{ filename: 'apps/demo/game.js', additions: 4, deletions: 1 }]
    });
    pr.body +=
      '\n## Review guide\nCheck apps/demo/game.js and pause twice to check drift.';
    const metadata = getScript(
      'gate-metadata.yml',
      'metadata',
      'Run Pre-Flight Checks'
    );
    expect(
      (await runScript(metadata, { github, context, env: { PR_NUMBER: '42' } }))
        .core.failed
    ).toEqual([]);
    const target = { ...args, prNumber: pr.number, headSha: pr.head.sha };
    for (const { id } of quality.GATES) {
      await quality.recordGate({
        ...target,
        sha: pr.head.sha,
        gate: id,
        result: 'success'
      });
    }
    await quality.evaluateVerdict(target);
    expect(github.state.dispatches.at(-1).workflow_id).toBe(
      'review-request.yml'
    );
    github.state.reviews = {
      42: [
        {
          user: { login: 'copilot-pull-request-reviewer[bot]' },
          commit_id: pr.head.sha
        }
      ]
    };
    await review.addressCopilotReview(target);
    expect(github.labels(42)).toContain('review-completed');
    await acceptance.schedule(target);
    const handoff = github.state.dispatches.at(-1);
    expect(handoff.workflow_id).toBe(gate);
    expect(handoff.inputs.contract).toBe(core.outputs.hash);
    context.payload.inputs = handoff.inputs;
    await acceptance.publish({ ...target, result: report() });
    const final = github.state.dispatches.at(-1);
    expect(final).toMatchObject({
      workflow_id: 'gate-security.yml',
      ref: 'main',
      inputs: { pr_number: '42', head_sha: pr.head.sha }
    });
    expect(github.state.statuses[pr.head.sha][0]).toMatchObject({
      context: 'gate/security',
      state: 'pending'
    });
    expect(github.comments(12)[1]).not.toContain('approve and merge');
    context.payload.inputs = final.inputs;
    const { core: pre } = await runScript(begin, { github, context });
    expect(pre.outputs.head_sha).toBe(pr.head.sha);
    const finalEnv = securityEnv(pre.outputs);
    github.rest.checks = {
      listForRef: async () => ({
        data: {
          check_runs: [
            {
              id: 42,
              name: 'CodeQL',
              app: { id: 57789, slug: 'github-advanced-security' },
              head_sha: pr.head.sha,
              pull_requests: [{ number: 42 }],
              status: 'completed',
              conclusion: 'success',
              completed_at: pre.outputs.started
            }
          ]
        }
      })
    };
    const evaluate = getScript(
      'gate-security.yml',
      'security-status',
      'Evaluate Security Results & Label PR'
    );
    const evaluation = await runScript(evaluate, {
      github,
      context,
      env: {
        ...finalEnv,
        HEAD_REF: pr.head.ref,
        STARTED: pre.outputs.started,
        DEP_REVIEW_RESULT: 'success',
        CODEQL_RESULT: 'success'
      }
    });
    expect(evaluation.core.failed).toEqual([]);
    expect(evaluation.core.outputs.passed).toBe('true');
    await runScript(finish, { github, context, env: finalEnv });
    expect(github.labels(42).sort()).toEqual([
      'acceptance-passed',
      'build-passed',
      'docs-passed',
      'lint-passed',
      'metadata-passed',
      'review-completed',
      'security-passed',
      'tests-passed'
    ]);
    expect(github.state.statuses[pr.head.sha][0]).toMatchObject({
      context: 'gate/security',
      state: 'success'
    });
    expect(
      (await runScript(begin, { github, context })).core.outputs.head_sha
    ).toBeUndefined();
    expect(github.state.dispatches.at(-1)).toEqual(final);
    expect(github.comments(12)).toHaveLength(2);
    expect(github.comments(12)[1]).toContain('approve and merge');
    expect(github.state.merges).toEqual([]);
  });

  it('checks a human-credited cloud PR against its contract and verified generated commits', async () => {
    const { args, pr, links, state } = await delivery();
    const { github } = args;
    pr.user = { login: 'requester' };
    pr.body +=
      '\n## Summary\nExplain how to pause a running game.\n## Verification\nChecked controls manually.\n## Acceptance evidence\n- **AC1:** Tested pause\n- AC2: Verified score';
    pr.changed_files = 1;
    github.rest.pulls.listFiles = async () => ({
      data: [{ filename: 'apps/demo/README.md', additions: 2, deletions: 1 }]
    });
    const event = {
      event: 'copilot_work_started',
      performed_via_github_app: { slug: 'copilot-swe-agent' }
    };
    github.rest.issues.listEventsForTimeline = async () => ({ data: [event] });
    const signed = (sha, message) => ({
      sha,
      committer: { login: 'web-flow' },
      commit: {
        message,
        verification: { verified: true },
        tree: { sha: 'base' }
      },
      parents: [{ sha: 'parent' }]
    });
    const commits = [
      signed('plan123', 'Initial plan'),
      signed('docs123', 'docs: explain pause'),
      signed(pr.head.sha, 'Merge stacked PR #43: docs: fix formatting')
    ];
    pr.commits = commits.length;
    github.rest.pulls.listCommits = async () => ({ data: commits });
    github.rest.git.getCommit = async () => ({
      data: { tree: { sha: 'base' } }
    });
    github.state.pulls.push({
      ...makePR({ number: 43, base: pr.head.ref }),
      merged: true,
      merge_commit_sha: pr.head.sha,
      merged_by: { type: 'Bot' },
      user: { login: 'github-actions[bot]' }
    });
    const script = getScript(
      'gate-metadata.yml',
      'metadata',
      'Run Pre-Flight Checks'
    );
    const check = async () =>
      (await runScript(script, { github, env: { PR_NUMBER: '42' } })).core
        .failed;
    expect(await check()).toEqual([]);
    const finishedBody = pr.body;
    pr.body = pr.body.replace(
      '## Acceptance evidence\n- **AC1:** Tested pause\n- AC2: Verified score',
      '> ### Acceptance criteria\n> - [ ] AC1: The clock stops.\n> - [ ] AC2: Resuming keeps the score.\n## Acceptance evidence\n> AC1: Copied from the issue.\nAC2: Unverified - browser check pending.'
    );
    const [missingEvidence] = await check();
    expect(missingEvidence).toContain('AC1');
    expect(missingEvidence).not.toContain('AC2');
    pr.body = finishedBody;
    event.performed_via_github_app.slug = 'another-app';
    expect((await check())[0]).toContain('plan123');
    event.performed_via_github_app.slug = 'copilot-swe-agent';
    commits[0].commit.tree.sha = 'changed';
    github.pr(43).merge_commit_sha = 'different';
    expect((await check())[0]).toContain(`plan123, ${pr.head.sha.slice(0, 7)}`);
    pr.body = pr.body.replace(
      'AC2: Verified score',
      '<!-- AC2: hidden -->\n```\nAC2: example\n```\nAC2: TBD'
    );
    expect((await check())[0]).toContain('AC2');
    expect(github.state.dispatches).toEqual([]);
    links.nodes = [];
    await seedQualityStatus(github, pr, 'success');
    await acceptance.schedule(args);
    expect(state()).toBe('error');
    expect(github.state.dispatches).toEqual([]);
  });

  it('recovers a lost review handoff once and reports a second timeout', async () => {
    const { args, state } = await delivery();
    const { github, headSha } = args;
    const sweep = () => acceptance.schedule({ ...args, waitingOnly: true });
    github.state.statuses[headSha][0].updated_at = '2020-01-01T00:00:00Z';
    await sweep();
    await sweep();
    expect(state()).toBe('pending');
    github.state.statuses[headSha][0].updated_at = '2020-01-01T00:00:00Z';
    await sweep();
    expect(state()).toBe('error');
    expect(github.state.dispatches).toEqual([
      expect.objectContaining({
        workflow_id: 'review-request.yml',
        inputs: { pr_number: '42' }
      })
    ]);
    expect(github.comments(12)[0]).toContain('retry_acceptance=true');
  });

  it('distinguishes a closing merge from manual closure in the delivery comment', async () => {
    for (const closer of [
      null,
      { ...merged, number: 42, headRefOid: 'a'.repeat(40) }
    ]) {
      const { args, issue, graph } = await delivery();
      issue.state = 'closed';
      args.context.payload = {
        ...args.context.payload,
        issue,
        action: 'closed'
      };
      graph.closedByPullRequestsReferences = {
        nodes: [],
        pageInfo: { hasNextPage: false }
      };
      graph.timelineItems.nodes = [{ closer }];
      await contract.issueChanged(args);
      expect(args.github.comments(12)[0]).toContain(
        closer
          ? 'Merged into the default branch'
          : 'Closed without verified delivery'
      );
    }
  });

  it.each(['edited', 'labeled', 'unlabeled'])(
    'invalidates green evidence when the approved issue is %s',
    async (action) => {
      const { args, issue, start, state, graph } = await delivery();
      const { github, headSha, context } = args;
      const spoof = {
        id: 101,
        issue_number: 12,
        user: { login: 'dev' },
        body: github.comments(12)[0]
      };
      github.state.comments.push(spoof);
      await start();
      await acceptance.publish({ ...args, result: report() });
      await acceptance.reconcile(args);
      expect(state()).toBe('success');
      expect(github.labels(42)).toContain('acceptance-passed');
      github.pr(42).labels.push({ name: 'security-passed' });
      expect(github.comments(12)).toHaveLength(2);
      expect(github.comments(12)[0]).toContain('gate/security');
      expect(spoof.body).not.toContain('ForgeFlow delivery');
      const changed = {
        name: action === 'labeled' ? 'investigation' : 'feat'
      };
      if (action === 'edited') issue.title = 'Change the requested behavior';
      if (action === 'labeled') issue.labels.push(changed);
      if (action === 'unlabeled') issue.labels = [label];
      graph.closedByPullRequestsReferences = {
        nodes: [{ repository, number: 42, headRefOid: headSha }],
        pageInfo: { hasNextPage: false }
      };
      context.payload = { ...context.payload, issue, action, label: changed };
      await triage.route(args);
      expect(state()).toBe('error');
      expect(github.labels(42)).toEqual([]);
      expect(github.comments(12)[0]).toContain('Approval expired');
      expect(github.state.dispatches.map((d) => d.workflow_id)).toEqual([
        gate,
        'gate-security.yml'
      ]);
    }
  );

  it.each([
    'push',
    'base',
    'edit',
    'contract',
    'review',
    'engineering',
    'draft',
    'retry'
  ])('does not certify stale security evidence after %s', async (change) => {
    const { args, pr, start, issue } = await delivery();
    const { github, context, headSha } = args;
    pr.base.sha = 'a'.repeat(40);
    await start();
    await acceptance.publish({ ...args, result: report() });
    context.payload.inputs = github.state.dispatches.at(-1).inputs;
    const { core } = await runScript(begin, { github, context });
    expect(core.outputs.head_sha).toBe(headSha);
    if (change === 'push') pr.head.sha = 'b'.repeat(40);
    if (change === 'base') pr.base.sha = 'c'.repeat(40);
    if (change === 'edit') pr.title += ' altered';
    if (change === 'contract') issue.labels = [];
    if (change === 'review') github.state.reviews = {};
    if (change === 'engineering')
      await seedQualityStatus(github, pr, 'pending');
    if (change === 'draft') pr.draft = true;
    if (change === 'retry') await acceptance.schedule({ ...args, retry: true });
    const result = await runScript(finish, {
      github,
      context,
      env: securityEnv(core.outputs)
    });
    expect(result.core.failed).toHaveLength(1);
    expect(
      github.state.statuses[headSha].find((s) => s.context === 'gate/security')
        .state
    ).not.toBe('success');
    expect(github.comments(12)[0]).not.toContain('approve and merge');
  });

  it('restores matching results after a same-revision rerun without restarting verification', async () => {
    const { args, start, pr } = await delivery();
    const { github, context } = args;
    pr.base.sha = 'a'.repeat(40);
    await start();
    await acceptance.publish({ ...args, result: report() });
    context.payload.inputs = github.state.dispatches.at(-1).inputs;
    const { core } = await runScript(begin, { github, context });
    await runScript(finish, {
      github,
      context,
      env: securityEnv(core.outputs)
    });
    expect(github.labels(42)).toEqual(['acceptance-passed', 'security-passed']);
    pr.labels = [];
    await acceptance.schedule(args);
    expect(github.labels(42)).toEqual(['acceptance-passed', 'security-passed']);
    expect(github.state.dispatches).toHaveLength(2);
    pr.labels = [];
    github.state.reviews = {};
    await acceptance.schedule(args);
    expect(github.labels(42)).toEqual([]);
  });

  it('does not start final checks by manual dispatch before acceptance or during a repair', async () => {
    const { args, pr, start } = await delivery();
    const { github, context, headSha } = args;
    const check = async () => {
      const result = await runScript(begin, {
        github,
        context: {
          ...context,
          payload: {
            ...context.payload,
            inputs: { pr_number: '42', head_sha: headSha }
          }
        }
      });
      expect(result.core.failed).toHaveLength(1);
      expect(result.core.outputs.head_sha).toBeUndefined();
    };
    await check();
    await start();
    await check();
    await acceptance.publish({ ...args, result: report() });
    github.state.pulls.push(
      makePR({
        number: 44,
        base: pr.head.ref,
        labels: ['security-remediation']
      })
    );
    await check();
  });

  it.each(['failure', 'cancelled'])(
    'keeps a %s final result separate and permits a manual retry on the accepted SHA',
    async (result) => {
      const { args, start, pr, state } = await delivery();
      const { github, context, headSha } = args;
      pr.base.sha = 'a'.repeat(40);
      await start();
      await acceptance.publish({ ...args, result: report() });
      context.payload.inputs = github.state.dispatches.at(-1).inputs;
      const { core } = await runScript(begin, { github, context });
      await runScript(finish, {
        github,
        context,
        env: { ...securityEnv(core.outputs), GATE_RESULT: result }
      });
      expect(github.state.statuses[headSha][0]).toMatchObject({
        context: 'gate/security',
        state: result === 'failure' ? 'failure' : 'error'
      });
      expect(github.labels(42)).toEqual(
        result === 'failure'
          ? ['acceptance-passed', 'security-failed']
          : ['acceptance-passed']
      );
      expect(state()).toBe('success');
      expect(github.comments(12)[0]).toContain(
        'gh workflow run gate-security.yml'
      );
      await acceptance.schedule({ ...args, waitingOnly: true });
      expect(github.state.dispatches).toHaveLength(2);
      context.payload.inputs = { pr_number: '42', head_sha: headSha };
      expect(
        (await runScript(begin, { github, context })).core.outputs.head_sha
      ).toBe(headSha);
    }
  );

  it('rechecks a superseded security repair only while its failed comparison is current', async () => {
    const { args, start, pr } = await delivery();
    const { github, context, headSha } = args;
    await start();
    await acceptance.publish({ ...args, result: report() });
    const final = github.state.dispatches.at(-1);
    const target = await acceptance.securityTarget(args);
    await acceptance.securityStatus(target, 'failure', 'Not passed');
    const repair = makePR({
      number: 43,
      branch: 'fix/repair',
      base: pr.head.ref,
      labels: ['security-remediation']
    });
    repair.head.repo = pr.head.repo;
    repair.user = { login: 'github-actions[bot]' };
    repair.mergeable = false;
    pr.changed_files = repair.changed_files = 1;
    github.state.pulls.push(repair);
    github.rest.pulls.listFiles = async () => ({
      data: [{ filename: 'apps/demo/game.js' }]
    });
    await runScript(
      getScript(
        'relay.yml',
        'auto-merge-stacked',
        'Consolidate Stacked PRs & Recheck'
      ),
      {
        github,
        context,
        env: {
          INPUT_BRANCH: pr.head.ref,
          SOURCE: 'Fix: CodeQL alerts (run 10)',
          AGENT_RESULT: 'success'
        }
      }
    );
    expect(github.labels(43)).toContain(quality.SUPERSEDED_LABEL);
    expect(github.state.dispatches.slice(1)).toEqual([final, final]);
    expect(github.state.statuses[headSha][0]).toMatchObject({
      context: 'gate/security',
      state: 'pending'
    });
  });

  it('retries a lost security dispatch once without rerunning review or acceptance', async () => {
    const { args, start, state } = await delivery();
    await start();
    const dispatch = vi.fn().mockRejectedValue(new Error('unavailable'));
    args.github.rest.actions.createWorkflowDispatch = dispatch;
    await expect(
      acceptance.publish({ ...args, result: report() })
    ).rejects.toThrow('unavailable');
    const sweep = () => acceptance.schedule({ ...args, waitingOnly: true });
    await expect(sweep()).rejects.toThrow('unavailable');
    await sweep();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(state()).toBe('success');
    expect(args.github.state.statuses[args.headSha][0]).toMatchObject({
      context: 'gate/security',
      state: 'error'
    });
  });

  it('detects revoked approval, a new dependency or a different approved revision on the same SHA', async () => {
    for (const change of ['label', 'prerequisite', 'reapproval']) {
      const { args, start, state, issue, graph } = await delivery();
      await start();
      await acceptance.publish({ ...args, result: report() });
      if (change === 'label') issue.labels = [];
      if (change === 'prerequisite') {
        graph.blockedBy.nodes = [prerequisite(8)];
        graph.issueDependenciesSummary.totalBlockedBy = 1;
      }
      if (change === 'reapproval') {
        graph.timelineItems.nodes[0].id = 'new-approval';
        const { hash } = await contract.eligibility({ ...args, issue });
        args.github.state.comments[0].body = `<!-- forgeflow:approved:${hash} -->`;
      }
      await acceptance.reconcile(args);
      expect(state(), change).toBe('error');
    }
  });

  it('reports failed or expired reviews, resumes on a late review and never corrects missing evidence', async () => {
    for (const reviewFailed of [false, true]) {
      const { args, state } = await delivery();
      const { github, headSha } = args;
      const reviews = github.state.reviews;
      github.state.reviews = {};
      await acceptance.schedule({ ...args, reviewFailed });
      if (!reviewFailed) {
        github.state.statuses[headSha][0].updated_at = '2020-01-01T00:00:00Z';
        await acceptance.schedule({ ...args, waitingOnly: true });
      }
      expect(state()).toBe('error');
      expect(github.comments(12)[0]).toContain('retry_acceptance=true');
      expect(github.state.dispatches).toEqual([]);
      github.state.reviews = reviews;
      await acceptance.schedule({ ...args, waitingOnly: true });
      expect(github.state.dispatches).toHaveLength(1);
      expect(args.core.outputs.correct).toBeUndefined();
    }
  });

  it('retries an interrupted verification only once, not malformed output', async () => {
    for (const result of ['', 'invalid']) {
      const { args, start, state } = await delivery();
      await start();
      await acceptance.publish({ ...args, result });
      await acceptance.schedule({ ...args, waitingOnly: true });
      if (!result) await acceptance.publish({ ...args, result });
      await acceptance.schedule({ ...args, waitingOnly: true });
      expect(args.github.state.dispatches).toHaveLength(result ? 1 : 2);
      expect(state()).toBe('error');
      expect(args.core.outputs.correct).toBeUndefined();
    }
  });

  it('keeps one actionable factory review notice through retries, a new head and approval', async () => {
    const { args, pr, links } = await delivery();
    const { github, core, context } = args;
    pr.user = { login: 'author' };
    links.nodes = [];
    pr.changed_files = 1;
    github.rest.pulls.listFiles = async () => ({
      data: [{ filename: 'factory/factory.schema.json' }]
    });
    const check = () => acceptance.framework({ ...args, headSha: pr.head.sha });
    const blocked = () => expect(check()).rejects.toThrow('independent');
    const spoof = '<!-- forgeflow:factory-review -->\nReviewed.';
    github.state.comments.push({
      issue_number: 42,
      id: 101,
      user: pr.user,
      body: spoof
    });
    await blocked();
    await blocked();
    const [original, notice] = github.comments(42);
    expect(original).toBe(spoof);
    expect(github.comments(42)).toHaveLength(2);
    expect(github.calls('issues.updateComment')).toHaveLength(0);
    expect(notice).toContain(pr.head.sha.slice(0, 7));
    expect(notice).toContain('factory/factory.schema.json');
    expect(notice).toContain('other than the PR author with write access');
    expect(notice).toContain('Re-run failed jobs');
    expect(notice).toContain(`/actions/runs/${context.runId}`);
    expect(core.summaryText).toContain('Independent review required');
    expect(github.state.statuses[pr.head.sha][0]).toMatchObject({
      context: 'gate/acceptance',
      state: 'error',
      description: expect.stringContaining('Independent review required')
    });

    pr.head.sha = 'b'.repeat(40);
    await blocked();
    await acceptance.framework(args); // Old run replayed after the push.
    expect(github.comments(42)).toHaveLength(2);
    expect(github.comments(42)[1]).toContain('bbbbbbb');
    expect(github.comments(42)[1]).not.toContain(args.headSha.slice(0, 7));

    github.state.reviews[42] = [
      {
        user: { login: 'reviewer', type: 'User' },
        state: 'APPROVED',
        commit_id: pr.head.sha
      }
    ];
    github.rest.repos.getCollaboratorPermissionLevel = async () => ({
      data: { permission: 'write' }
    });
    await check();
    expect(
      github.state.statuses[pr.head.sha].find(
        (s) => s.context === 'gate/acceptance'
      )?.state
    ).toBe('success');
    expect(github.comments(42)).toEqual([
      spoof,
      expect.stringContaining('no longer blocking')
    ]);
  });

  it('does not request approval for invalid scope or leave an old review instruction active', async () => {
    const { args, pr, state } = await delivery();
    const files = [
      { filename: '.github/scripts/factory.cjs' },
      { filename: 'apps/shop/main.js' }
    ];
    args.github.rest.pulls.listFiles = async () => ({ data: files });
    const check = () => {
      pr.changed_files = files.length;
      return acceptance.framework(args);
    };
    await expect(check()).rejects.toThrow('separately');
    expect(state()).toBe('error');
    expect(args.github.comments(42)).toEqual([]);
    files.pop();
    await expect(check()).rejects.toThrow('independent');
    files.push({ filename: 'apps/shop/main.js' });
    await expect(check()).rejects.toThrow('separately');
    expect(args.github.comments(42)).toEqual([
      expect.stringContaining('could not be verified')
    ]);
    expect(args.github.comments(42)[0]).not.toContain('**Approve**');
  });

  it('limits not-applicable statuses to a complete framework-only diff with no contract', async () => {
    const { args, pr, state, links } = await delivery();
    const { github } = args;
    const file = {
      filename: 'docs/review.md',
      previous_filename: 'apps/store/index.js'
    };
    github.rest.pulls.listFiles = async () => ({ data: [file] });
    pr.changed_files = 1;
    await acceptance.framework(args);
    expect(state()).toBeUndefined();
    delete file.previous_filename;
    pr.changed_files = 2;
    await expect(acceptance.framework(args)).rejects.toThrow('framework-only');
    pr.changed_files = 1;
    await acceptance.framework(args);
    expect(state()).toBe('error');
    pr.user = { login: 'dev' };
    links.nodes = [];
    pr.labels = [
      'metadata-passed',
      'review-completed',
      'acceptance-passed',
      'security-failed',
      'custom'
    ].map((name) => ({ name }));
    await acceptance.framework({ ...args, headSha: 'previous' });
    expect(state()).toBe('error');
    expect(github.labels(42)).toContain('security-failed');
    await acceptance.framework(args);
    expect(state()).toBe('success');
    expect(github.labels(42)).toEqual(['custom']);
    expect(github.state.statuses[pr.head.sha][0]).toMatchObject({
      context: 'gate/security',
      state: 'success',
      description: expect.stringContaining('not applicable')
    });
    expect(github.qualityStatuses(pr.head.sha)[0].description).toContain(
      'not applicable'
    );
    expect(github.state.dispatches).toEqual([]);
  });

  it('blocks unrelated work even when all product criteria pass', async () => {
    const { args, start, state } = await delivery();
    await start();
    await acceptance.publish({ ...args, result: report('passed', 'failed') });
    expect(state()).toBe('failure');
    expect(args.github.labels(42)).toEqual(['acceptance-failed']);
    expect(args.github.comments(42)[0]).toContain('| Scope | failed');
    expect(args.core.outputs.correct).toBe('true');
  });

  it.each([
    [true, 'passed', 'error'],
    [false, 'failed', 'error'],
    [false, 'passed', 'success']
  ])(
    'checks protected diff evidence against automatic=%s, scope=%s',
    async (automatic, scope, expected) => {
      const authorized = !automatic && scope === 'passed';
      const { args, start, state } = await delivery({
        automatic,
        scope: authorized
          ? 'Change who can read saved scores in apps/demo.'
          : undefined
      });
      await start();
      await acceptance.publish({
        ...args,
        result: report('passed', scope, ['authorization'])
      });
      expect(state()).toBe(expected);
      expect(args.core.outputs.correct).toBeUndefined();
      expect(
        args.github.state.dispatches.some(
          (d) => d.workflow_id === 'gate-security.yml'
        )
      ).toBe(authorized);
      if (!authorized)
        expect(args.github.comments(42)[0]).toContain(
          'Maintainer: inspect the cited diff'
        );
    }
  );

  it('cannot certify a diff assessed against a different protected-area policy', async () => {
    const { args, start, state } = await delivery();
    await start();
    args.context.payload.inputs.protected_areas = '[]';
    await acceptance.publish({ ...args, result: report() });
    expect(state()).toBe('error');
    expect(args.core.outputs.correct).toBeUndefined();
  });
  it('pins the reviewed SHA, publishes evidence and does not dispatch twice', async () => {
    const { args, start, state } = await delivery();
    const { github, core, headSha } = args;
    await start();
    await start();
    expect(github.state.dispatches).toEqual([
      expect.objectContaining({
        workflow_id: gate,
        ref: 'main',
        inputs: expect.objectContaining({
          pr_number: '42',
          issue_number: '12',
          head_sha: headSha
        })
      })
    ]);
    expect(state()).toBe('pending');
    await runScript(
      getScript(gate, 'conclusion', 'Publish verified acceptance evidence'),
      {
        ...args,
        env: { RESULT: report() }
      }
    );
    expect(state()).toBe('success');
    expect(github.comments(42)[0]).toContain('2/2 passed');
    await acceptance.schedule(args);
    await acceptance.schedule({ ...args, waitingOnly: true });
    expect(github.state.dispatches.map((d) => d.workflow_id)).toEqual([
      gate,
      'gate-security.yml'
    ]);
    expect(core.outputs.correct).toBeUndefined();
  });

  it('ignores stale and dismissed reviews even for an ordinary PR without a contract', async () => {
    const { args, pr, links, start, state } = await delivery();
    pr.user = { login: 'dev' };
    links.nodes = [];
    const reviewed = args.github.state.reviews[42][0];
    reviewed.commit_id = 'previous';
    await start();
    expect(state()).toBe('pending');
    reviewed.commit_id = pr.head.sha;
    reviewed.state = 'DISMISSED';
    await start();
    expect(state()).toBe('pending');
    expect(args.github.state.dispatches).toEqual([]);
  });

  it('waits for a late review and resumes via the review watchdog', async () => {
    const { args, start, state } = await delivery();
    const { github } = args;
    const reviews = github.state.reviews;
    github.state.reviews = {};
    await start();
    expect(state()).toBe('pending');
    expect(github.state.dispatches).toHaveLength(0);
    github.state.reviews = reviews;
    await acceptance.schedule({ ...args, waitingOnly: true });
    expect(github.state.dispatches[0].workflow_id).toBe(gate);
  });

  it('does not treat a missing agent contract as an ordinary PR', async () => {
    const { args, start, state, links, pr } = await delivery();
    links.nodes = [];
    await start();
    expect(state()).toBe('error');
    pr.user = { login: 'dev' };
    await acceptance.schedule({ ...args, retry: true });
    expect(state()).toBe('success');
    expect(args.github.labels(42)).not.toContain('acceptance-passed');
    expect(args.github.state.dispatches.map((d) => d.workflow_id)).toEqual([
      'gate-security.yml'
    ]);
  });

  it('invalidates changed criteria, ignoring a spoofed approval', async () => {
    const { args, start, state, issue } = await delivery();
    await start();
    issue.body = body.replace('clock', 'timer');
    args.github.state.comments.push({
      user: { login: 'dev' },
      issue_number: 12,
      body: `<!-- forgeflow:approved:${contract.digest(issue)} -->`
    });
    await acceptance.publish({ ...args, result: report() });
    expect(state()).toBe('error');
    expect(args.github.comments(42)).toEqual([]);
  });

  it('never reports a stale result on a different head', async () => {
    const { args, pr, start } = await delivery();
    await start();
    pr.head.sha = 'b'.repeat(40);
    await acceptance.publish({ ...args, result: report() });
    expect(args.github.state.statuses[pr.head.sha]).toBeUndefined();
    expect(args.github.comments(42)).toEqual([]);
  });

  it.each([
    '',
    'not JSON',
    report('unknown'),
    report('passed', 'passed', ['not-a-policy-area']),
    report('passed', 'passed', null),
    report().replace('Maintainability', 'Scope'),
    report().replace('Review guide', 'AC3'),
    report().replace('AC2', 'AC1'),
    report('unverified')
  ])(
    'blocks missing, malformed or unverified results without asking for a correction: %#',
    async (result) => {
      const { args, start, state } = await delivery();
      await start();
      await acceptance.publish({ ...args, result });
      expect(state()).toBe('error');
      expect(args.github.labels(42)).toEqual([]);
      expect(args.core.outputs.correct).toBeUndefined();
    }
  );

  it('requests at most one Copilot correction per PR and keeps the engineering verdict separate', async () => {
    const { args, start, state } = await delivery();
    await start();
    await acceptance.publish({ ...args, result: report('failed') });
    expect(state()).toBe('failure');
    expect(args.core.outputs.correct).toBe('true');
    args.github.rest.users = {
      getAuthenticated: async () => ({ data: { id: 123 } })
    };
    await acceptance.correct(args);
    args.github.state.comments.at(-1).user = { id: 123 };
    await acceptance.correct(args);
    expect(
      args.github.comments(42).filter((c) => c.includes('@copilot'))
    ).toHaveLength(1);
    expect(args.github.qualityStatuses(args.headSha)[0].state).toBe('success');
  });
});
