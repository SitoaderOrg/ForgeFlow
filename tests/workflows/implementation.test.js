import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import {
  createContext,
  createCore,
  createGitHub,
  getScript,
  loadWorkflow,
  runScript
} from './helpers/harness.js';

const require = createRequire(import.meta.url);
const contract = require('../../.github/scripts/contract.cjs');
const readiness = require('../../.github/scripts/readiness.cjs');
const bot = { login: 'copilot-swe-agent[bot]' };
const label = { name: 'ready-for-agent' };
const assignment = 'issue-assign-copilot.yml';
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
const body = `### Expected outcome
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
    labels: [label],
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
      'Human approval rule': 'Missing'
    });
  });
});

describe('ready-for-agent handoff', () => {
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
    context.payload.issue = { number: 9, repository_url: 'repo' };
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
      getScript(assignment, 'targets', 'Find approved dependents'),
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
    for (const step of loadWorkflow(assignment).jobs.assign.steps.slice(1)) {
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
