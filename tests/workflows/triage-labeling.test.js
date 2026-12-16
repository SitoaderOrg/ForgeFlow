import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ROOT,
  createContext,
  createGitHub,
  getScript,
  loadAgentFrontmatter,
  loadWorkflow,
  makePR,
  runScript
} from './helpers/harness.js';

const existingLabels = new Set([
  'accessibility',
  'agentic-workflows',
  'bug',
  'build',
  'chore',
  'ci',
  'dependencies',
  'docs',
  'docs-changed',
  'duplicate',
  'feat',
  'good first issue',
  'help wanted',
  'invalid',
  'javascript',
  'needs-approval',
  'needs-info',
  'needs-planning',
  'perf',
  'question',
  'refactor',
  'test',
  'ui'
]);

describe('issue triage', () => {
  const frontmatter = loadAgentFrontmatter('issue-triage.md');

  it('accepts completed GitHub forms and agent Markdown under the installed policy', () => {
    const require = createRequire(import.meta.url);
    const { parseFactory } = require('../../.github/scripts/factory.cjs');
    const { implementation } = require('../../.github/scripts/contract.cjs');
    const policy = parseFactory(
      fs.readFileSync(path.join(ROOT, 'factory', 'FACTORY.md'), 'utf8')
    );
    const directory = path.join(ROOT, '.github', 'ISSUE_TEMPLATE');
    const labels = [];
    for (const file of fs
      .readdirSync(directory)
      .filter((name) => name.endsWith('.yml') && name !== 'config.yml')) {
      const form = parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      const kind = form.body.find(({ id }) => id === 'kind');
      for (const type of form.labels ?? kind.attributes.options) {
        labels.push(type);
        const value = (label) =>
          label === 'Acceptance criteria'
            ? '- [ ] AC1: Result observed.'
            : label === 'Kind'
              ? type
              : 'Confirmed detail.';
        const body = form.body
          .map(({ attributes: { label } }) => `### ${label}\n${value(label)}`)
          .join('\n');
        for (const text of [body, body.replaceAll('### ', '## ')]) {
          const result = implementation(
            { labels: [{ name: type }], body: text },
            type,
            policy.contracts.issues
          );
          if (type === 'investigation')
            expect(result.error).toContain('implementation label');
          else expect(result).toEqual({ ids: ['AC1'] });
        }
      }
    }
    expect(labels.sort()).toEqual(
      [...Object.keys(policy.contracts.issues.types), 'investigation'].sort()
    );
  });

  it('stages one read-only assessment and publishes only after detection', () => {
    expect(frontmatter.on.workflow_dispatch.inputs.snapshot.required).toBe(
      true
    );
    expect(frontmatter.if).toContain("github.actor == 'github-actions[bot]'");
    expect(frontmatter.permissions.issues).toBe('read');
    expect(frontmatter.on.label_command).toBeUndefined();
    expect(frontmatter['safe-outputs'].staged).toBe(true);
    expect(frontmatter['safe-outputs']['add-labels']).toBeUndefined();
    expect(frontmatter['safe-outputs']['add-comment']).toBeUndefined();
    expect(frontmatter['safe-outputs']['assign-to-agent']).toBeUndefined();
    const publisher = frontmatter.jobs.conclusion['pre-steps'].find(
      (s) => s.env?.RESULT
    );
    expect(publisher.env.RESULT).toContain("needs.agent.result == 'success'");
    expect(publisher.env.RESULT).toContain(
      "needs.detection.result == 'success'"
    );
    expect(publisher.env.RESULT).toContain("detection_success == 'true'");
  });

  it('retries inside detection and blocks publication if no verdict arrives', async () => {
    const { detection, conclusion } = loadWorkflow(
      'issue-triage.lock.yml'
    ).jobs;
    const execute = detection.steps.findIndex(
      (step) => step.id === 'detection_agentic_execution'
    );
    expect(execute).toBeGreaterThan(0);
    const setup = detection.steps.slice(0, execute).map((step) => step.run);
    expect(setup.join('\n')).toMatch(
      /THREAT_DETECTION_RETRIES=1\b.*>>.*\$GITHUB_ENV/
    );
    const publisher = conclusion.steps.find((step) => step.env?.RESULT);
    const { core } = await runScript(publisher.with.script, {
      env: { RESULT: '' }
    });
    expect(core.failed).toEqual([
      'Triage evidence unavailable. No work authorized.'
    ]);
  });
});

describe('pull request auto-labeling', () => {
  const workflow = loadWorkflow('auto-label.yml');
  const labeler = parse(
    fs.readFileSync(path.join(ROOT, '.github', 'labeler.yml'), 'utf8')
  );

  it('takes no PR code or artifacts into the default-branch writer', () => {
    const signal = loadWorkflow('pr-scope.yml');
    expect(signal.on.pull_request.types).toEqual([
      'opened',
      'reopened',
      'synchronize',
      'ready_for_review'
    ]);
    expect(signal.permissions).toEqual({});
    expect(workflow.on.workflow_run.workflows).toEqual([signal.name]);
    expect(workflow.on.workflow_run.types).toEqual(['completed']);
    const steps = workflow.jobs.label.steps;
    expect(
      steps
        .filter((s) => s.uses?.startsWith('actions/checkout'))
        .map((s) => s.with.ref)
    ).toEqual(['${{ github.sha }}']);
    expect(steps.some((s) => s.uses?.includes('download-artifact'))).toBe(
      false
    );
    expect(
      steps.find((s) => s.uses === 'actions/labeler@v6').with
    ).toMatchObject({
      'pr-number': '${{ steps.pr.outputs.number }}',
      'sync-labels': false
    });
  });

  async function resolve(owner, overrides = {}, duplicate = false) {
    const pr = makePR({ number: 17 });
    pr.head.repo = { id: 55, owner: { login: owner } };
    const workflow_run = {
      path: '.github/workflows/pr-scope.yml',
      head_repository: pr.head.repo,
      head_branch: pr.head.ref,
      head_sha: pr.head.sha,
      pull_requests: owner === 'octo' ? [{ number: 17 }] : [],
      ...overrides
    };
    const github = createGitHub();
    github.rest.pulls.list = async ({ head, base }) => {
      expect(head).toBe(`${owner}:${pr.head.ref}`);
      expect(base).toBe('main');
      return { data: duplicate ? [pr, { ...pr, number: 18 }] : [pr] };
    };
    const { core } = await runScript(
      getScript('auto-label.yml', 'label', 'Resolve current PR'),
      {
        github,
        context: createContext({
          eventName: 'workflow_run',
          payload: { workflow_run }
        })
      }
    );
    return core;
  }

  it.each(['octo', 'fork-owner'])(
    'resolves a current PR from %s',
    async (owner) => {
      expect((await resolve(owner)).outputs.number).toBe('17');
    }
  );

  it.each([
    { head_sha: 'stale' },
    { pull_requests: [{ number: 19 }] },
    { head_repository: { id: 66, owner: { login: 'octo' } } },
    { head_repository: null },
    { path: '.github/workflows/other.yml' }
  ])('refuses a mismatched event: %j', async (overrides) => {
    expect((await resolve('octo', overrides)).outputs.number).toBeUndefined();
  });

  it('will not guess between ambiguous fork candidates', async () => {
    const core = await resolve('fork-owner', {}, true);
    expect(core.failed[0]).toContain('Ambiguous');
    expect(core.outputs.number).toBeUndefined();
  });

  it.each([
    [[], 'test: cover scoring', [{ labels: ['perf', 'ui'] }], ['perf', 'ui']],
    [[], 'test: cover scoring', [], ['test']],
    [[], 'fix(app): stop crash', [], ['bug']],
    [
      ['bug'],
      'test: cover scoring',
      [{ labels: ['perf', 'ui'] }],
      ['bug', 'ui']
    ],
    [[], 'style: format', [], []],
    [[], 'feat: add pause', [{ labels: ['feat', 'bug'] }], ['feat']]
  ])(
    'labels a PR %j titled %s from issues %j as %j',
    async (existing, title, issues, expected) => {
      const require = createRequire(import.meta.url);
      const {
        labelWorkType
      } = require('../../.github/scripts/conventions.cjs');
      const pr = makePR({ number: 17, title, labels: existing });
      const github = createGitHub({ pulls: [pr] });
      github.graphql = async () => ({
        repository: {
          pullRequest: {
            closingIssuesReferences: {
              pageInfo: { hasNextPage: false },
              nodes: issues.map((_, i) => ({
                number: 40 + i,
                repository: { nameWithOwner: 'octo/demo' }
              }))
            }
          }
        }
      });
      github.rest.issues.get = async ({ issue_number }) => ({
        data: {
          labels: issues[issue_number - 40].labels.map((name) => ({ name }))
        }
      });
      const context = createContext();
      await labelWorkType({ github, context, core: {}, pr });
      expect(github.labels(17)).toEqual(expected);
    }
  );

  it('only uses existing labels and maps each to specific path patterns', () => {
    expect(Object.keys(labeler).sort()).toEqual(
      ['agentic-workflows', 'dependencies', 'docs-changed', 'javascript'].sort()
    );
    for (const [label, rules] of Object.entries(labeler)) {
      expect(existingLabels.has(label), `${label} exists`).toBe(true);
      expect(rules).toHaveLength(1);
      expect(
        rules[0]['changed-files'][0]['any-glob-to-any-file']
      ).not.toHaveLength(0);
    }
  });
});
