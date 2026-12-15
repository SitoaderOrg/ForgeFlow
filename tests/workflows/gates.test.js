import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ROOT,
  createContext,
  createCore,
  createGitHub,
  getScript,
  loadWorkflow,
  makePR,
  makeRun,
  makeTempDir,
  quality,
  readWorkflow,
  seedQualityStatus,
  runScript
} from './helpers/harness.js';

const BRANCH = 'feat/sample';
const { regressions } = createRequire(import.meta.url)(
  '../../.github/scripts/maintainability.cjs'
);
const tempDirs = [];
const tmp = () => {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tempDirs.length)
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
});

function world(prOverrides = {}, initial = {}) {
  const pr = makePR({ number: 20, branch: BRANCH, ...prOverrides });
  const github = createGitHub({ pulls: [pr], ...initial });
  return { github, pr: github.pr(20) };
}

const gateContext = (overrides = {}) =>
  createContext({ eventName: 'pull_request', runId: 321, ...overrides });

const dispatched = (github, workflow) =>
  github.state.dispatches.filter((d) => d.workflow_id === workflow);

async function record(github, gate, result, extra = {}) {
  const job = { tests: 'test', docs: 'docs-drift' }[gate] || gate;
  const pr = github.pr(20);
  await runScript(getScript(`gate-${gate}.yml`, job, 'Record gate result'), {
    github,
    env: {
      PR_NUMBER: '20',
      HEAD_SHA: pr.head.sha,
      GATE_RESULT: result,
      CHECKED_REVISION: quality.revision(pr),
      ...extra
    }
  });
}

// ---------------------------------------------------------------------------

describe('gate workflows: Resolve PR context', () => {
  const steps = [
    ['gate-lint.yml', 'lint'],
    ['gate-tests.yml', 'test'],
    ['gate-docs.yml', 'docs-drift'],
    ['gate-build.yml', 'build']
  ];

  it.each(steps)(
    '%s resolves refs from the PR when dispatched alone',
    async (file, job) => {
      const { github, pr } = world();
      const { core } = await runScript(
        getScript(file, job, 'Resolve PR context'),
        {
          github,
          context: createContext({ ref: `refs/heads/${BRANCH}` }),
          env: { PR_NUMBER: '20', HEAD_REF: '', HEAD_SHA: '', BASE_REF: '' }
        }
      );
      expect(core.failed).toEqual([]);
      if (file !== 'gate-build.yml') expect(core.outputs.head_ref).toBe(BRANCH);
      if (core.outputs.head_sha)
        expect(core.outputs.head_sha).toBe(pr.head.sha);
      if (core.outputs.base_ref) expect(core.outputs.base_ref).toBe('main');
    }
  );

  it.each(steps)(
    '%s refuses a dispatch on the wrong ref',
    async (file, job) => {
      const { github } = world();
      const { core } = await runScript(
        getScript(file, job, 'Resolve PR context'),
        {
          github,
          context: createContext({ ref: 'refs/heads/main' }),
          env: { PR_NUMBER: '20' }
        }
      );
      expect(core.failed[0]).toContain(`Re-run with --ref ${BRANCH}`);
    }
  );

  it.each(steps.filter(([file]) => file !== 'gate-build.yml'))(
    '%s prefers the refs passed by the pipeline',
    async (file, job) => {
      const { github } = world();
      const { core } = await runScript(
        getScript(file, job, 'Resolve PR context'),
        {
          github,
          context: gateContext(),
          env: {
            PR_NUMBER: '20',
            HEAD_REF: 'from-pipeline',
            HEAD_SHA: 'abc',
            BASE_REF: 'develop'
          }
        }
      );
      expect(core.outputs.head_ref).toBe('from-pipeline');
      if ('base_ref' in core.outputs)
        expect(core.outputs.base_ref).toBe('develop');
    }
  );
});

// ---------------------------------------------------------------------------

describe('gate-metadata.yml (Metadata gate)', () => {
  const description =
    '## Summary\nShow the basket total before checkout.\n## Verification\nBasket tests passed.\n';
  const guide =
    description +
    '## Review guide\nStart at apps/shop/main.js and verify the basket total.';
  const reason =
    '\n## Size justification\nThe versioned schema and client must change together.';
  function metadata(overrides = {}, initial = {}) {
    const { github, pr } = world({ body: guide, ...overrides }, initial);
    const files = [
      { filename: 'apps/shop/main.js', additions: 10, deletions: 2 }
    ];
    pr.changed_files = files.length;
    pr.user = { login: 'author' };
    pr.commits = 1;
    github.rest.pulls.listCommits = async () => ({
      data: [{ sha: pr.head.sha, commit: { message: 'feat: add basket' } }]
    });
    github.graphql = async () => ({
      repository: {
        pullRequest: { closingIssuesReferences: { nodes: [], pageInfo: {} } }
      }
    });
    github.rest.pulls.listFiles = async () => ({ data: files });
    return { github, pr, files };
  }
  const script = getScript(
    'gate-metadata.yml',
    'metadata',
    'Run Pre-Flight Checks'
  );
  const run = (github) =>
    runScript(script, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH }
    });

  it('passes valid metadata and clears needs-metadata', async () => {
    const { github } = metadata({ labels: ['needs-metadata'] });
    const { core } = await run(github);
    expect(core.failed).toEqual([]);
    await record(github, 'metadata', 'success');
    expect(github.labels(20)).toEqual(['metadata-passed']);
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain('✅ PASS');
  });

  it('rejects the untouched PR template and accepts visible answers without optional sections', async () => {
    const template = fs.readFileSync(
      path.join(ROOT, '.github', 'pull_request_template.md'),
      'utf8'
    );
    const { github, pr } = metadata({ body: template });
    const { core } = await run(github);
    expect(core.failed[0]).toContain('## Summary');
    expect(core.failed[0]).toContain('## Verification');
    expect(core.failed[0]).toContain('## Review guide');
    pr.body = template
      .replace(
        '## Summary',
        '## Summary\nShow the basket total before checkout.'
      )
      .replace(
        '## Review guide',
        '## Review guide\nRead apps/shop/main.js and verify the total.'
      )
      .replace(
        '## Verification',
        '## Verification\nUnverified: checkout service unavailable.'
      );
    expect((await run(github)).core.failed).toEqual([]);
  });

  it.each([
    ['Summary', 'Too short'],
    ['Summary', '<!-- This is only template guidance. -->'],
    ['Verification', 'TBD'],
    ['Verification', '```\nTests passed\n```']
  ])(
    'does not count filler in %s as a completed field: %s',
    async (name, filler) => {
      const { github } = metadata({
        body: guide.replace(
          new RegExp(`## ${name}\\n.*`),
          `## ${name}\n${filler}`
        )
      });
      const { core } = await run(github);
      expect(core.failed[0]).toContain(`## ${name}`);
      expect(
        dispatched(github, 'fix-metadata.lock.yml')[0].inputs.findings
      ).toContain(`## ${name}`);
    }
  );

  it('cannot stamp a new title with the earlier preflight result', async () => {
    const { github, pr } = metadata();
    const { core: checked } = await run(github);
    expect(checked.outputs.revision).toBe(quality.revision(pr));
    pr.title = 'unchecked';
    const { core } = await runScript(
      getScript('gate-metadata.yml', 'metadata', 'Record gate result'),
      {
        github,
        env: {
          PR_NUMBER: '20',
          HEAD_SHA: pr.head.sha,
          GATE_RESULT: 'success',
          CHECKED_REVISION: checked.outputs.revision
        }
      }
    );
    expect(core.failed[0]).toContain('revision changed');
    expect(github.state.statuses[pr.head.sha][0].state).toBe('error');
    expect(github.labels(20)).not.toContain('metadata-passed');
  });

  it.each([
    ['a non-conventional title', { title: 'Added a sample feature' }],
    ['an empty description', { body: '' }],
    ['a short description', { body: 'too short' }],
    ['placeholder text', { body: 'TODO: describe this change properly later' }],
    [
      'template text',
      { body: 'Please fill this out before merging the change.' }
    ]
  ])(
    'fails %s, labels the PR and dispatches Fix: PR metadata',
    async (_, change) => {
      const { github } = metadata(change);
      const { core } = await run(github);
      expect(core.failed[0]).toContain(
        'Gate: PR metadata failed with 1 error(s)'
      );
      await record(github, 'metadata', 'failure');
      expect(github.labels(20)).toContain('metadata-failed');
      expect(dispatched(github, 'fix-metadata.lock.yml')).toHaveLength(1);
      expect(dispatched(github, 'fix-metadata.lock.yml')[0].ref).toBe(BRANCH);
      expect(core.summaryText).toContain('dispatch status: **dispatched**');
    }
  );

  it('accepts a copilot branch for any author but still requires an approved issue for an agent', async () => {
    const { github, pr } = metadata({ branch: 'copilot/add-controls' });
    expect((await run(github)).core.failed).toEqual([]);
    pr.user = { login: 'copilot-swe-agent[bot]' };
    const { core } = await run(github);
    expect(core.failed[0]).not.toContain('Branch name');
    expect(core.failed[0]).toContain('Link the approved issue');
  });

  it('reports unfinished metadata on a native agent draft without starting a second writer until handoff', async () => {
    const { github, pr } = metadata({ title: '[WIP] Add basket', draft: true });
    const { owner, repo } = gateContext().repo;
    pr.head.repo = { full_name: `${owner}/${repo}` };
    github.rest.issues.listEventsForTimeline = async () => ({
      data: [
        {
          event: 'copilot_work_started',
          performed_via_github_app: { slug: 'copilot-swe-agent' }
        }
      ]
    });
    const { core } = await run(github);
    expect(core.failed[0]).toContain('PR title');
    expect(dispatched(github, 'fix-metadata.lock.yml')).toHaveLength(0);
    expect(core.summaryText).toContain('ready for review');
    pr.draft = false;
    expect((await run(github)).core.failed[0]).toContain('PR title');
    expect(dispatched(github, 'fix-metadata.lock.yml')).toHaveLength(1);
  });

  it('checks the full commit list and never asks a metadata fixer to rewrite history', async () => {
    const { github, pr } = metadata();
    pr.commits = 2;
    await expect(run(github)).rejects.toThrow('verify all PR commits');
    github.rest.pulls.listCommits = async () => ({
      data: [
        { sha: 'bad1234', commit: { message: 'Initial plan' } },
        { sha: pr.head.sha, commit: { message: 'fix: correct total' } }
      ]
    });
    expect((await run(github)).core.failed[0]).toContain('bad1234');
    expect(github.state.dispatches).toEqual([]);
  });

  it('fails a bad branch name without dispatching an agent (agents cannot rename branches)', async () => {
    const { github } = metadata({ branch: 'my_random_branch' });
    const { core } = await run(github);
    expect(core.failed[0]).toContain('Branch name');
    expect(github.state.dispatches).toEqual([]);
    await record(github, 'metadata', 'failure');
    expect(github.labels(20)).toEqual(['metadata-failed']);
  });

  it.each([
    'feat/x',
    'fix/y-1',
    'user/docs/readme',
    'alice-chore-cleanup',
    'ci/pipeline.v2'
  ])('accepts the branch name %s', async (branch) => {
    const { github } = metadata({ branch });
    const { core } = await run(github);
    expect(core.failed).toEqual([]);
  });

  it.each([
    'feat(api): add auth',
    'fix: bug',
    'chore(deps-dev): bump',
    'revert: undo'
  ])('accepts the title %s', async (title) => {
    const { github } = metadata({ title });
    expect((await run(github)).core.failed).toEqual([]);
  });

  it('reports every failing check', async () => {
    const { github } = metadata({ branch: 'bad', title: 'bad', body: '' });
    const { core } = await run(github);
    expect(core.failed[0]).toContain('3 error(s)');
    const [repair] = dispatched(github, 'fix-metadata.lock.yml');
    expect(repair.inputs.findings).toContain('PR title');
    expect(repair.inputs.findings).not.toContain('Branch name');
  });

  it('requires a guide naming a file from the final diff, not just a placeholder', async () => {
    const { github, pr } = metadata();
    pr.body =
      '## Review guide\n<!-- Start at apps/shop/main.js -->\n## Size justification\nJustification for apps/shop/main.js';
    expect((await run(github)).core.failed[0]).toContain('Review guide');
    expect(dispatched(github, 'fix-metadata.lock.yml')).toHaveLength(1);
  });

  it('allows a brief single-page docs change, but not a renamed source or large guide', async () => {
    const { github, files } = metadata({
      body: '## Summary\nCorrect the documented checkout steps.\n## Verification\nFollowed the steps locally.'
    });
    files[0].filename = 'apps/shop/docs/checkout.md';
    expect((await run(github)).core.failed).toEqual([]);
    files[0].previous_filename = 'apps/shop/payment.js';
    expect((await run(github)).core.failed[0]).toContain('Review guide');
    delete files[0].previous_filename;
    files[0].additions = 201;
    expect((await run(github)).core.failed[0]).toContain('Review guide');
  });

  it.each([
    [200, 'Small'],
    [201, 'Medium'],
    [400, 'Medium'],
    [401, 'Large'],
    [800, 'Large'],
    [801, 'Excessive']
  ])('budgets %i lines and separates lockfile churn', async (lines, size) => {
    const { github, pr, files } = metadata();
    files[0].additions = lines - 2;
    files.push({
      filename: 'apps/shop/package-lock.json',
      additions: 4000,
      deletions: 1
    });
    pr.changed_files++;
    const { core } = await run(github);
    expect(core.summaryText).toContain(`${size}: ${lines} handwritten`);
    expect(core.summaryText).toContain('4001 generated');
    expect(core.failed.length).toBe(lines > 400 ? 1 : 0);
    expect(github.state.dispatches).toEqual([]);
  });

  it('accepts only an explicit independent human exception on the current commit', async () => {
    const { github, pr, files } = metadata({ body: guide + reason });
    files[0].additions = 1000;
    const review = {
      user: { login: 'maintainer', type: 'User' },
      body: 'ForgeFlow: allow large PR',
      state: 'APPROVED',
      commit_id: pr.head.sha
    };
    github.rest.repos.getCollaboratorPermissionLevel = async () => ({
      data: { permission: 'write' }
    });
    for (const change of [
      { commit_id: 'old' },
      { user: { type: 'Bot', login: 'assistant' } },
      { user: { type: 'User', login: 'author' } },
      { body: 'Looks good' },
      { state: 'DISMISSED' }
    ]) {
      github.state.reviews = { 20: [{ ...review, ...change }] };
      expect((await run(github)).core.failed).toHaveLength(1);
    }
    github.state.reviews = { 20: [review] };
    expect((await run(github)).core.failed).toEqual([]);
  });

  it('respects the remediation budget', async () => {
    const runs = [1, 2].map((id) =>
      makeRun({ id, workflow: 'fix-metadata.lock.yml', branch: BRANCH })
    );
    const { github } = metadata({ title: 'bad title' }, { runs });
    const { core } = await run(github);
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain('**exhausted**');
    expect(core.failed).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

function lintWorkspace(files) {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const out = path.join(dir, 'super-linter-output', 'super-linter');
  fs.mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(out, name), text);
  }
  return dir;
}

describe('gate-lint.yml (Lint gate)', () => {
  it('reports new complexity but not a relocated historical violation', () => {
    const fn = `function legacy(x) { ${'if (x) return 1;'.repeat(12)} }`;
    expect(regressions(fn, `\n${fn}`, 'example.js')).toEqual([]);
    const worse = fn.replace('{', '{ if (!x) return 0;');
    expect(regressions(worse, fn, 'example.js')).toEqual([]);
    expect(regressions(fn, worse, 'example.js')).toHaveLength(1);
    const added = `${fn}\n${fn.replace('legacy', 'added')}`;
    expect(regressions(fn, added, 'example.js')).toMatchObject([
      { ruleId: 'complexity', line: 2 }
    ]);
  });
  const failure = getScript(
    'gate-lint.yml',
    'lint',
    'Handle Lint Failure (Trigger Autonomous Remediation)'
  );

  it('only runs the handlers for the matching outcome', () => {
    const steps = loadWorkflow('gate-lint.yml').jobs.lint.steps;
    const byName = (n) => steps.find((s) => s.name.startsWith(n));
    expect(byName('Handle Lint Failure').if).toBe(
      "failure() && steps.super-linter.outcome == 'failure'"
    );
  });

  it('labels the PR and hands the linter output to the lint fixer', async () => {
    const workspace = lintWorkspace({
      'super-linter-parallel-stdout-JAVASCRIPT_ES':
        '\x1b[31m/github/workspace/src/a.js\x1b[0m\n  1:7  error  x is unused  no-unused-vars\n✖ 1 problem',
      'super-linter-parallel-stdout-YAML': 'no errors found',
      'super-linter-parallel-stderr-JSON': '',
      'unrelated.log': 'error everywhere'
    });
    const { github } = world();
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH, GITHUB_WORKSPACE: workspace }
    });
    await record(github, 'lint', 'failure');
    expect(github.labels(20)).toEqual(['lint-failed']);
    const [d] = dispatched(github, 'fix-lint.lock.yml');
    expect(d.ref).toBe(BRANCH);
    expect(d.inputs.pr_number).toBe('20');
    expect(d.inputs.findings).toContain('### JAVASCRIPT_ES');
    expect(d.inputs.findings).toContain('src/a.js');
    expect(d.inputs.findings).not.toContain('/github/workspace/');
    expect(d.inputs.findings).not.toContain('\x1b[');
    expect(d.inputs.findings).not.toContain('YAML');
    expect(d.inputs.findings).not.toContain('unrelated');
    expect(d.inputs.findings).toContain('actions/runs/321');
    expect(core.summaryText).toContain('Stacked Pull Request');
  });

  it('still dispatches when no linter output was captured', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const { github } = world();
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH, GITHUB_WORKSPACE: dir }
    });
    expect(core.warnings.join()).toContain(
      'Could not read Super-Linter output'
    );
    expect(
      dispatched(github, 'fix-lint.lock.yml')[0].inputs.findings
    ).toContain('(no linter output captured)');
  });

  it('waits for an open stacked lint PR instead of dispatching again', async () => {
    const stacked = makePR({
      number: 21,
      branch: 'lint-fix',
      base: BRANCH,
      labels: ['lint-remediation']
    });
    const { github } = world({}, { pulls: [stacked] });
    github.state.pulls.push(makePR({ number: 20, branch: BRANCH }));
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: {
        PR_NUMBER: '20',
        HEAD_REF: BRANCH,
        GITHUB_WORKSPACE: lintWorkspace({})
      }
    });
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain('**pending-stacked-pr**');
  });

  it('clears lint-failed when the gate passes', async () => {
    const { github } = world({ labels: ['lint-failed', 'docs-failed'] });
    await record(github, 'lint', 'success');
    expect(github.labels(20)).toEqual(['docs-failed', 'lint-passed']);
  });
});

// ---------------------------------------------------------------------------

describe('gate-tests.yml (Tests & coverage gate)', () => {
  it('distinguishes a documentation edit from untested app code in the actual gate', () => {
    const steps = loadWorkflow('gate-tests.yml').jobs.test.steps;
    const script = steps.find((s) => s.id === 'run-tests').run;
    const cwd = tmp();
    fs.mkdirSync(path.join(cwd, 'apps', 'shop'), { recursive: true });
    const run = (file) =>
      spawnSync(
        'bash',
        [
          '-e',
          '-c',
          `GITHUB_OUTPUT="$PWD/result"; GITHUB_STEP_SUMMARY="$PWD/summary"
git() { printf '%s\\0' "$FILE"; }
${script}`
        ],
        {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            FILE: file,
            RUNNER_TEMP: '.',
            BASE_REF: 'main'
          }
        }
      );
    const docs = run('apps/shop/README.md');
    expect(docs.status, docs.stderr).toBe(0);
    expect(fs.readFileSync(path.join(cwd, 'result'), 'utf8')).toContain(
      'not_applicable=true'
    );
    const code = run('apps/shop/cart.js');
    expect(code.status, code.stderr).toBe(1);
    expect(fs.readFileSync(path.join(cwd, 'result'), 'utf8')).toContain(
      'unsupported=true'
    );
    expect(
      steps.find((s) => s.name.startsWith('Handle Test Failure')).if
    ).toContain("outputs.unsupported != 'true'");
  });
  const failure = getScript(
    'gate-tests.yml',
    'test',
    'Handle Test Failure (Trigger Autonomous Remediation)'
  );
  const success = getScript('gate-tests.yml', 'test', 'Summarize test result');

  it('extracts the relevant test output for the tests fixer', async () => {
    const temp = makeTempDir();
    tempDirs.push(temp);
    fs.writeFileSync(
      path.join(temp, 'test-output.log'),
      [
        'RUN v5',
        '📁 Testing apps/sample',
        '\x1b[31m FAIL tests/a.test.js > adds\x1b[0m',
        'AssertionError: expected 1 to be 2',
        'noise line',
        'ERROR: Coverage for lines (61%) does not meet threshold (80%)'
      ].join('\n')
    );
    const { github } = world();
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH, RUNNER_TEMP: temp }
    });
    await record(github, 'tests', 'failure');
    expect(github.labels(20)).toEqual(['tests-failed']);
    const { findings } = dispatched(github, 'fix-tests.lock.yml')[0].inputs;
    expect(findings).toContain('📁 Testing apps/sample');
    expect(findings).toContain('FAIL tests/a.test.js');
    expect(findings).toContain('AssertionError');
    expect(findings).toContain('threshold');
    expect(findings).not.toContain('noise line');
    expect(findings).not.toContain('\x1b[');
    expect(core.summaryText).toContain('dispatch status: **dispatched**');
  });

  it('warns but still dispatches when the log is missing', async () => {
    const temp = makeTempDir();
    tempDirs.push(temp);
    const { github } = world();
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH, RUNNER_TEMP: temp }
    });
    expect(core.warnings.join()).toContain('Could not read test output');
    expect(dispatched(github, 'fix-tests.lock.yml')).toHaveLength(1);
  });

  it('does not dispatch while the generator is already running', async () => {
    const runs = [
      makeRun({
        id: 5,
        workflow: 'fix-tests.lock.yml',
        branch: BRANCH,
        status: 'in_progress',
        conclusion: null
      })
    ];
    const { github } = world({}, { runs });
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20', HEAD_REF: BRANCH, RUNNER_TEMP: tmp() }
    });
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain('**in-progress**');
  });

  it('clears test-required when tests pass', async () => {
    const { github } = world({ labels: ['test-required'] });
    const { core } = await runScript(success, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20' }
    });
    await record(github, 'tests', 'success');
    expect(github.labels(20)).toEqual(['tests-passed']);
    expect(core.summaryText).toContain('passed');
  });
});

// ---------------------------------------------------------------------------

describe('gate-build.yml (Build gate)', () => {
  const failure = getScript(
    'gate-build.yml',
    'build',
    'Summarize build failure'
  );
  const success = getScript(
    'gate-build.yml',
    'build',
    'Summarize build result'
  );

  it('labels build-failed and fails without dispatching an agent', async () => {
    const { github } = world();
    const { core } = await runScript(failure, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20' }
    });
    await record(github, 'build', 'failure');
    expect(github.labels(20)).toEqual(['build-failed']);
    expect(github.state.dispatches).toEqual([]);
    expect(core.failed[0]).toContain('build or compilation failed');
  });

  it('clears build-failed on success', async () => {
    const { github } = world({ labels: ['build-failed'] });
    await runScript(success, {
      github,
      context: gateContext(),
      env: { PR_NUMBER: '20' }
    });
    await record(github, 'build', 'success');
    expect(github.labels(20)).toEqual(['build-passed']);
  });
});

// ---------------------------------------------------------------------------

describe('gate-docs.yml (Documentation drift gate)', () => {
  const detect = getScript(
    'gate-docs.yml',
    'docs-drift',
    'Identify affected apps'
  );
  const a = 'apps/a/src/game.js';
  const b = 'apps/b/src/clock.py';
  const guide = 'apps/a/docs/product.md';
  const readme = 'apps/b/README.md';
  it.each([
    [[guide], ['a']],
    [
      ['apps/a/game.test.js', 'apps/a/test_clock.py', 'apps/a/vite.config.ts'],
      ['a']
    ],
    [[a, guide], ['a']],
    [
      [a, readme, 'docs/framework.md'],
      ['a', 'b']
    ],
    [
      ['apps/a/package.json', 'apps/b/options.yml'],
      ['a', 'b']
    ],
    [['docs/framework.md'], []],
    [
      [{ filename: b, previous_filename: a, status: 'renamed' }, readme],
      ['a', 'b']
    ],
    [
      [
        { filename: a, status: 'removed' },
        { filename: guide, status: 'removed' }
      ],
      ['a']
    ]
  ])('requires evidence for every affected app for %j', async (paths, apps) => {
    const { github, pr } = world();
    pr.base.sha = 'b'.repeat(40);
    pr.changed_files = paths.length;
    github.rest.pulls.listFiles = async () => ({
      data: paths.map((p) => (typeof p === 'string' ? { filename: p } : p))
    });
    const { core } = await runScript(detect, {
      github,
      env: { PR_NUMBER: '20', HEAD_SHA: pr.head.sha }
    });
    expect(JSON.parse(core.outputs.apps)).toEqual(apps);
  });

  it('rejects truncated file lists', async () => {
    const { github, pr } = world();
    pr.changed_files = 2;
    pr.base.sha = 'b'.repeat(40);
    github.rest.pulls.listFiles = async () => ({ data: [{ filename: guide }] });
    const { core } = await runScript(detect, {
      github,
      env: { PR_NUMBER: '20', HEAD_SHA: pr.head.sha }
    });
    expect(core.failed[0]).toContain('diff');
    expect(core.outputs.apps).toBeUndefined();
  });

  const script = getScript(
    'gate-docs.yml',
    'docs-drift',
    'Evaluate Gate & Trigger Documentation Agent'
  );
  const base = 'a'.repeat(40);
  const accurate = {
    app: 'a',
    outcome: 'accurate',
    guide,
    evidence: 'Setup shows the renamed option.'
  };
  const gap = {
    app: 'b',
    outcome: 'drift',
    evidence: 'The install guide still tells users to pass --old.'
  };
  function scenario() {
    const { github, pr } = world({ labels: ['docs-not-required'] });
    pr.head.repo = { full_name: 'octo/demo' };
    pr.base.sha = base;
    github.rest.repos.getContent = vi
      .fn()
      .mockResolvedValue({ data: { type: 'file' } });
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'docs-assessment'));
    const env = {
      PR_NUMBER: '20',
      HEAD_REF: BRANCH,
      HEAD_SHA: pr.head.sha,
      BASE_SHA: base,
      RUNNER_TEMP: dir,
      APPS: '["a","b"]'
    };
    const assess = (apps, extra = {}) => {
      const message = JSON.stringify({
        apps,
        head: env.HEAD_SHA,
        base,
        ...extra
      });
      fs.writeFileSync(
        path.join(dir, 'docs-assessment', 'docs-evidence.json'),
        JSON.stringify({ items: [{ type: 'noop', message }] })
      );
      return runScript(script, { github, env });
    };
    return { github, pr, env, assess };
  }

  it('correlates evidence to the exact trusted dispatch, never the latest run', async () => {
    const { github, env } = scenario();
    const launch = () =>
      runScript(
        getScript(
          'gate-docs.yml',
          'docs-drift',
          'Request read-only documentation assessment'
        ),
        { github, env }
      );
    github.rest.actions.createWorkflowDispatch = vi
      .fn()
      .mockResolvedValueOnce({ data: { workflow_run_id: 123 } })
      .mockResolvedValueOnce({ data: null });
    expect((await launch()).core.outputs.run_id).toBe('123');
    expect(github.rest.actions.createWorkflowDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        workflow_id: 'gate-docs-assessment.lock.yml',
        ref: 'main',
        return_run_details: true,
        inputs: { pr_number: '20', head_sha: env.HEAD_SHA, base_sha: base }
      })
    );
    expect((await launch()).core.failed[0]).toContain('unavailable');
  });

  it('dispatches only the cited mismatch even with a legacy exemption', async () => {
    const { github, env, assess } = scenario();
    const { core } = await assess([accurate, gap]);
    expect(core.failed[0]).toContain('Documentation drift');
    await record(github, 'docs', 'failure', { NOT_APPLICABLE: 'true' });
    expect(github.labels(20)).toContain('docs-failed');
    const [d] = dispatched(github, 'fix-docs.lock.yml');
    expect(d.inputs.findings).toBe(
      `Assessed head: ${env.HEAD_SHA}\nb (drift): ${gap.evidence}`
    );
  });

  it('passes a private refactor and an already accurate guide without dispatching', async () => {
    const { github, env, assess } = scenario();
    const { core } = await assess([
      accurate,
      {
        app: 'b',
        outcome: 'not-needed',
        evidence: 'Private helper rename; public usage and setup unchanged.'
      }
    ]);
    expect(core.failed).toEqual([]);
    expect(github.rest.repos.getContent).toHaveBeenCalledWith(
      expect.objectContaining({ ref: env.HEAD_SHA, path: guide })
    );
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText).toContain(guide);
    expect(core.summaryText).toContain('Private helper');
  });

  it('blocks unavailable evidence instead of passing or fixing a partial report', async () => {
    const { github, assess } = scenario();
    const { core } = await assess([
      {
        app: 'a',
        outcome: 'unverified',
        evidence: 'Could not read the app guide.'
      },
      gap
    ]);
    expect(core.failed[0]).toContain('unverified');
    for (const rows of [
      [gap],
      [gap, gap],
      [accurate, { ...gap, outcome: 'pass' }],
      [{ ...accurate, guide: readme }, gap]
    ]) {
      await expect(assess(rows)).rejects.toThrow();
    }
    await expect(assess([accurate, gap], { head: 'old' })).rejects.toThrow(
      'revision'
    );
    await expect(assess([accurate, gap], { base: 'old' })).rejects.toThrow(
      'revision'
    );
    expect(github.state.dispatches).toEqual([]);
  });

  it('does not trust an accurate verdict pointing to a directory or an unreadable guide', async () => {
    const { github, assess } = scenario();
    github.rest.repos.getContent
      .mockResolvedValueOnce({ data: [] })
      .mockRejectedValueOnce(new Error('Guide not found'));
    expect((await assess([accurate, gap])).core.failed[0]).toContain(
      'cited guide is not a file'
    );
    await expect(assess([accurate, gap])).rejects.toThrow('Guide not found');
    expect(github.state.dispatches).toEqual([]);
  });

  it('does not act on a superseded head or repair a same-named branch in the wrong repo', async () => {
    const { github, pr, env, assess } = scenario();
    pr.head.sha = 'new';
    expect((await assess([accurate, gap])).core.failed[0]).toContain(
      'PR changed'
    );
    pr.head.sha = env.HEAD_SHA;
    pr.head.repo.full_name = 'fork/demo';
    expect((await assess([accurate, gap])).core.failed[0]).toContain('fork');
    expect(github.state.dispatches).toEqual([]);
  });

  it('waits for an open stacked docs PR', async () => {
    const { github, assess } = scenario();
    github.state.pulls.push(
      makePR({
        number: 22,
        branch: 'docs-fix',
        base: BRANCH,
        labels: ['doc-remediation']
      })
    );
    const { core } = await assess([accurate, gap]);
    expect(github.state.dispatches).toEqual([]);
    expect(core.failed[0]).toContain('pending-stacked-pr');
    expect(core.failed).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe('gate-security.yml (Security gate)', () => {
  const annotation = {
    path: 'apps/demo/index.js',
    start_line: 12,
    annotation_level: 'failure',
    message: 'sample'
  };
  const evidence = { conclusion: 'failure' };
  const script = getScript(
    'gate-security.yml',
    'security-status',
    'Evaluate Security Results & Label PR'
  );
  const run = async (
    github,
    env,
    overrides = {},
    annotations = [annotation]
  ) => {
    const pr = github.pr(20);
    const sha = pr.head.sha;
    pr.head.repo = { full_name: 'octo/demo' };
    pr.user = { login: 'author' };
    github.graphql = async () => ({
      repository: {
        pullRequest: {
          closingIssuesReferences: {
            nodes: [],
            pageInfo: { hasNextPage: false }
          }
        }
      }
    });
    github.state.reviews = {
      20: [
        {
          user: { login: 'copilot-pull-request-reviewer[bot]' },
          commit_id: sha
        }
      ]
    };
    await seedQualityStatus(github, pr, 'success');
    const acceptance = createRequire(import.meta.url)(
      '../../.github/scripts/acceptance.cjs'
    );
    const context = createContext();
    await acceptance.schedule({
      github,
      context,
      core: createCore(),
      prNumber: 20,
      headSha: sha
    });
    const dispatch = github.state.dispatches.pop();
    expect(dispatch.workflow_id).toBe('gate-security.yml');
    github.rest.checks = {
      listForRef: vi.fn().mockResolvedValue({
        data: {
          check_runs: [
            {
              name: 'CodeQL',
              id: 42,
              app: { id: 57789, slug: 'github-advanced-security' },
              head_sha: sha,
              pull_requests: [{ number: 20 }],
              status: 'completed',
              conclusion: 'success',
              completed_at: '2026-01-01T00:01:00Z',
              ...overrides
            }
          ]
        }
      }),
      listAnnotations: vi.fn().mockResolvedValue({ data: annotations })
    };
    return runScript(script, {
      github,
      context,
      env: {
        ACCEPTANCE_ID: dispatch.inputs.acceptance_id,
        PR_NUMBER: '20',
        HEAD_REF: BRANCH,
        HEAD_SHA: sha,
        STARTED: '2026-01-01T00:00:00Z',
        ...env
      }
    });
  };

  it.each([
    { head_sha: 'old' },
    { pull_requests: [{ number: 21 }] },
    { app: { slug: 'github-actions' } },
    { app: { id: 123, slug: 'github-advanced-security' } },
    { status: 'in_progress' },
    { completed_at: '2025-12-31T23:59:59Z' },
    { conclusion: 'cancelled' }
  ])(
    'cannot accept an unrelated or incomplete native verdict: %j',
    async (check) => {
      const { github } = world({ labels: ['codeql-alert'] });
      await expect(
        run(
          github,
          { DEP_REVIEW_RESULT: 'success', CODEQL_RESULT: 'success' },
          check
        )
      ).rejects.toThrow('CodeQL');
      expect(github.labels(20)).toEqual(['codeql-alert']);
      expect(github.state.dispatches).toEqual([]);
    }
  );

  it('waits for processing, rejects ambiguous checks and never guesses from an empty result', async () => {
    const { codeScanningResult } = createRequire(import.meta.url)(
      '../../.github/scripts/code-scanning.cjs'
    );
    const check = {
      id: 1,
      name: 'CodeQL',
      app: { id: 57789, slug: 'github-advanced-security' },
      head_sha: 'candidate',
      pull_requests: [{ number: 20 }],
      status: 'completed',
      completed_at: '2026-01-01T01:10:00Z',
      conclusion: 'success'
    };
    const listForRef = vi
      .fn()
      .mockResolvedValueOnce({ data: { check_runs: [] } })
      .mockResolvedValueOnce({
        data: { check_runs: [{ ...check, status: 'in_progress' }] }
      })
      .mockResolvedValueOnce({ data: { check_runs: [check] } })
      .mockResolvedValueOnce({
        data: { check_runs: [check, { ...check, id: 2 }] }
      })
      .mockResolvedValue({ data: { check_runs: [] } });
    const sleep = vi.fn();
    const result = () =>
      codeScanningResult({
        github: { rest: { checks: { listForRef } } },
        context: createContext(),
        prNumber: 20,
        sha: 'candidate',
        since: '2026-01-01T01:00:00Z',
        sleep
      });
    expect(await result()).toEqual({ result: 'success' });
    expect(sleep).toHaveBeenCalledTimes(2);
    await expect(result()).rejects.toThrow('Ambiguous');
    await expect(result()).rejects.toThrow('No fresh');
  });

  it('only runs when the PR was resolved', () => {
    const job = loadWorkflow('gate-security.yml').jobs['security-status'];
    expect(job.if).toBe(
      "always() && needs.detect-environment.outputs.head_sha != ''"
    );
    expect(job.needs).toEqual([
      'detect-environment',
      'dependency-review',
      'codeql-analysis'
    ]);
  });

  it.each([
    ['success', 'success'],
    ['skipped', 'success']
  ])(
    'passes with dependency review %s and CodeQL %s and clears alerts',
    async (dep, codeql) => {
      const { github } = world({
        labels: ['dependency-alert', 'codeql-alert', 'lint-failed']
      });
      const { core } = await run(github, {
        DEP_REVIEW_RESULT: dep,
        HAS_DEPENDENCIES: 'false',
        CODEQL_RESULT: codeql
      });
      expect(core.failed).toEqual([]);
      expect(github.labels(20)).toEqual(['lint-failed']);
      expect(github.state.dispatches).toEqual([]);
    }
  );

  it.each([
    ['success', 'skipped'],
    ['skipped', 'success'],
    ['cancelled', 'success'],
    ['failure', 'success'],
    ['success', 'cancelled'],
    ['success', 'failure']
  ])(
    'does not claim a pass or request a repair without evidence (%s, %s)',
    async (dep, codeql) => {
      const { github } = world({ labels: ['codeql-alert'] });
      const { core } = await run(github, {
        DEP_REVIEW_RESULT: dep,
        HAS_DEPENDENCIES: 'true',
        CODEQL_RESULT: codeql
      });
      expect(core.failed[0]).toContain('retry');
      expect(github.labels(20)).toEqual(['codeql-alert']);
      expect(github.state.dispatches).toEqual([]);
    }
  );

  it('dispatches the dependency fixer for vulnerable dependencies', async () => {
    const { github } = world();
    const { core } = await run(github, {
      DEP_REVIEW_RESULT: 'failure',
      DEP_FINDINGS: 'true',
      CODEQL_RESULT: 'success'
    });
    expect(core.failed[0]).toContain('Security vulnerabilities');
    expect(github.labels(20)).toEqual(['dependency-alert']);
    expect(dispatched(github, 'fix-dependencies.lock.yml')).toHaveLength(1);
    expect(dispatched(github, 'fix-codeql.lock.yml')).toHaveLength(0);
  });

  it('hands off only failing app annotations from the native results check', async () => {
    const { github } = world();
    await run(
      github,
      {
        DEP_REVIEW_RESULT: 'skipped',
        HAS_DEPENDENCIES: 'false',
        CODEQL_RESULT: 'success'
      },
      evidence,
      [
        annotation,
        { ...annotation, path: '.github/scripts/helper.cjs' },
        { ...annotation, annotation_level: 'warning', message: 'ignore' }
      ]
    );
    expect(github.labels(20)).toEqual(['codeql-alert']);
    const { findings } = dispatched(github, 'fix-codeql.lock.yml')[0].inputs;
    expect(findings).toContain('apps/demo/index.js:12');
    expect(findings).not.toMatch(/helper.cjs|ignore/);
  });

  it('blocks without requesting a speculative repair if a failed check has no app evidence', async () => {
    const { github } = world();
    const { core } = await run(
      github,
      { DEP_REVIEW_RESULT: 'success', CODEQL_RESULT: 'success' },
      evidence,
      []
    );
    expect(core.failed[0]).toContain('without actionable');
    expect(github.state.dispatches).toEqual([]);
  });

  it('dispatches both fixers when both scans fail, sharing one stacked label', async () => {
    const { github } = world();
    const { core } = await run(
      github,
      {
        DEP_REVIEW_RESULT: 'failure',
        DEP_FINDINGS: 'true',
        CODEQL_RESULT: 'success'
      },
      evidence
    );
    expect(github.state.dispatches.map((d) => d.workflow_id)).toEqual([
      'fix-dependencies.lock.yml',
      'fix-codeql.lock.yml'
    ]);
    expect(core.summaryText).toContain('Dependency fixer: **dispatched**');
    expect(core.summaryText).toContain('CodeQL fixer: **dispatched**');
    expect(github.state.dispatches[1].inputs.findings).toContain(
      'apps/demo/index.js:12'
    );
    expect(github.labels(20).sort()).toEqual([
      'codeql-alert',
      'dependency-alert'
    ]);
  });

  it('holds both fixers while a stacked security PR is open', async () => {
    const { github } = world();
    github.state.pulls.push(
      makePR({
        number: 23,
        branch: 'sec-fix',
        base: BRANCH,
        labels: ['security-remediation']
      })
    );
    const { core } = await run(
      github,
      {
        DEP_REVIEW_RESULT: 'failure',
        DEP_FINDINGS: 'true',
        CODEQL_RESULT: 'success'
      },
      evidence
    );
    expect(github.state.dispatches).toEqual([]);
    expect(core.summaryText.match(/pending-stacked-pr/g)).toHaveLength(2);
  });
});

describe('scan-codeql.yml (the only CodeQL configuration)', () => {
  const scan = loadWorkflow('scan-codeql.yml');
  const steps = scan.jobs.analyze.steps;
  const step = (name) => steps.find((s) => s.name === name);

  it('waits for GitHub to process the PR upload instead of gating local artifacts', () => {
    const job = loadWorkflow('gate-security.yml').jobs['codeql-analysis'];
    expect(job.uses).toBe('./.github/workflows/scan-codeql.yml');
    expect(job.with).toEqual({
      sha: '${{ needs.detect-environment.outputs.head_sha }}',
      upload_ref: 'refs/pull/${{ inputs.pr_number }}/head'
    });
    expect(job.permissions['security-events']).toBe('write');
    expect(step('Perform CodeQL Analysis').with['wait-for-processing']).toBe(
      true
    );
    expect(step('Fail on CodeQL Findings')).toBeUndefined();
  });

  it('also scans main on push and on a schedule', () => {
    expect(scan.on.push.branches).toEqual(['main']);
    expect(scan.on.schedule).toHaveLength(1);
    expect(scan.on.pull_request).toBeUndefined();
  });

  it('uploads the results of the head it analyzed, to the PR', () => {
    const analyze = step('Perform CodeQL Analysis').with;
    expect(analyze.upload).toBe(
      "${{ github.event.pull_request.head.repo.fork && 'never' || 'always' }}"
    );
    expect(analyze.ref).toBe('${{ inputs.upload_ref }}');
    expect(analyze.sha).toBe("${{ inputs.upload_ref && inputs.sha || '' }}");
    expect(step('Checkout Code').with.ref).toBe(
      '${{ inputs.sha || github.sha }}'
    );
  });

  it('keeps the coverage of the former default setup', () => {
    expect(step('Initialize CodeQL').with.queries).toBe('security-extended');
    const detect = scan.jobs.languages.steps.find(
      (s) => s.name === 'Detect languages'
    ).run;
    expect(detect).toContain('add_lang actions none');
    expect(detect).toContain('add_lang javascript-typescript none');
    expect(detect).toContain('add_lang rust none');
  });

  it('builds Kotlin, which CodeQL cannot analyze without a build', () => {
    const detect = scan.jobs.languages.steps.find(
      (s) => s.name === 'Detect languages'
    ).run;
    expect(detect).toMatch(
      /if has '\\\.kt\$'; then\s+add_lang java-kotlin autobuild\s+elif has '\\\.java\$'; then\s+add_lang java-kotlin none/
    );
  });

  it('reports source files CodeQL cannot analyze instead of passing silently', () => {
    const detect = scan.jobs.languages.steps.find(
      (s) => s.name === 'Detect languages'
    ).run;
    expect(detect).toContain('::notice title=Not scanned by CodeQL::');
    expect(detect).toMatch(/\\\.\(php\|scala\|.*\|sh\|.*\|sql\|/);
  });

  it('uses CodeQL Action v4', () => {
    for (const s of steps.filter((s) => s.uses?.includes('codeql-action')))
      expect(s.uses).toMatch(/@v4$/);
  });
});

// ---------------------------------------------------------------------------

describe('review-request.yml', () => {
  const text = readWorkflow('review-request.yml');

  it('uses current engineering evidence, not display labels, to request review', async () => {
    const { github, pr } = world({ labels: ['lint-passed'] });
    const decide = () =>
      runScript(
        getScript(
          'review-request.yml',
          'review-request',
          'Decide on a Copilot review'
        ),
        {
          github,
          env: { PR_NUMBER: '20', HEAD_SHA: pr.head.sha }
        }
      );
    await seedQualityStatus(github, pr, 'failure');
    expect((await decide()).core.failed).toHaveLength(1);
    await seedQualityStatus(github, pr, 'success');
    pr.labels = [{ name: 'lint-failed' }];
    expect((await decide()).core.outputs.request).toBe('initial');
    pr.title += ' changed';
    expect((await decide()).core.failed).toHaveLength(1);
    expect(text).not.toContain('BLOCKING_LABELS');
    expect(text).toContain('OPEN_STACKED');
  });

  it('never merges the feature PR (final approval is human)', () => {
    expect(text).not.toMatch(
      /gh pr merge|--auto|enablePullRequestAutoMerge|pulls\/\$PR_NUM\/merge/
    );
  });
});

describe('gate workflows: per-gate status and verdict', () => {
  it.each(['build', 'tests', 'docs'])(
    'keeps non-applicable %s green without showing a pass',
    async (gate) => {
      const { github, pr } = world({ labels: [`${gate}-failed`, 'other'] });
      await record(github, gate, 'success', { NOT_APPLICABLE: 'true' });
      expect(github.state.statuses[pr.head.sha][0].state).toBe('success');
      expect(github.labels(20)).toEqual(['other']);
    }
  );

  const GATE_JOBS = [
    ['gate-metadata.yml', 'metadata', 'metadata'],
    ['gate-lint.yml', 'lint', 'lint'],
    ['gate-build.yml', 'build', 'build'],
    ['gate-tests.yml', 'test', 'tests'],
    ['gate-docs.yml', 'docs-drift', 'docs']
  ];

  it('covers every gate listed in pr-quality.cjs', () => {
    expect(GATE_JOBS.map(([file, , gate]) => [gate, file])).toEqual(
      quality.GATES.map((g) => [g.id, g.workflow])
    );
  });

  describe.each(GATE_JOBS)('%s', (file, job, gate) => {
    const wf = loadWorkflow(file);

    it('knows whether it runs inside the pipeline', () => {
      expect(wf.on.workflow_call.inputs.from_pipeline).toEqual(
        expect.objectContaining({ type: 'boolean', default: true })
      );
      expect(wf.on.workflow_call.inputs.head_sha).toBeDefined();
      expect(wf.on.workflow_dispatch.inputs.pr_number).toBeDefined();
      expect((wf.jobs[job].permissions || wf.permissions).statuses).toBe(
        'write'
      );
    });

    it(`records the gate/${gate} status as the last step, whatever the outcome`, () => {
      const steps = wf.jobs[job].steps;
      const record = steps[steps.length - 1];
      expect(record.name).toBe('Record gate result');
      expect(record.if).toMatch(/^always\(\)/);
      expect(record.env).toEqual(
        expect.objectContaining({
          HEAD_SHA: '${{ inputs.head_sha || github.sha }}',
          GATE_RESULT:
            gate === 'docs'
              ? "${{ job.status == 'failure' && steps.decision.outputs.drift != 'true' && 'unverified' || job.status }}"
              : '${{ job.status }}'
        })
      );
      expect(record.with.script).toContain(`gate: '${gate}'`);
    });

    it('publishes the verdict only when re-checked alone', () => {
      const verdict = wf.jobs.verdict;
      expect(verdict.needs).toEqual([job]);
      expect(verdict.if).toBe('${{ always() && !inputs.from_pipeline }}');
      expect(verdict.uses).toBe('./.github/workflows/verdict.yml');
      expect(verdict.with).toEqual({
        pr_number: '${{ inputs.pr_number }}',
        gate,
        gate_result: `\${{ needs.${job}.result }}`,
        sha: '${{ github.sha }}'
      });
      expect(verdict.permissions).toEqual(
        expect.objectContaining({
          statuses: 'write',
          actions: 'write',
          issues: 'write',
          'pull-requests': 'write'
        })
      );
    });

    it('records the job result for the checked commit', async () => {
      const pr = makePR({ number: 20, branch: BRANCH });
      const github = createGitHub({ pulls: [pr] });
      await runScript(getScript(file, job, 'Record gate result'), {
        github,
        env: { PR_NUMBER: '20', HEAD_SHA: pr.head.sha, GATE_RESULT: 'failure' }
      });
      const gates = await quality.getGateStatuses({
        github,
        context: createContext(),
        sha: pr.head.sha
      });
      expect(gates[gate].state).toBe('failure');
      expect(github.labels(20)).toEqual([`${gate}-failed`]);
    });
  });
});

describe('verdict.yml', () => {
  const wf = loadWorkflow('verdict.yml');
  const script = getScript(
    'verdict.yml',
    'verdict',
    'Publish pr-quality status'
  );

  it('serializes verdicts per PR without cancelling', () => {
    expect(wf.jobs.verdict.concurrency).toEqual({
      group: "verdict-${{ inputs.pr_number || 'watchdog' }}",
      'cancel-in-progress': false
    });
    expect(Object.keys(wf.on.workflow_call.inputs)).toEqual([
      'pr_number',
      'gate',
      'gate_result',
      'sha'
    ]);
    expect(wf.on.workflow_dispatch.inputs.pr_number.required).toBe(true);
    expect(wf.permissions.statuses).toBe('write');
  });

  it('marks the reporting gate as errored when it never recorded a result', async () => {
    const pr = makePR({ number: 20, branch: BRANCH });
    const github = createGitHub({ pulls: [pr] });
    const { core } = await runScript(script, {
      github,
      env: {
        PR_NUMBER: '20',
        GATE: 'lint',
        GATE_RESULT: 'cancelled',
        GATE_SHA: pr.head.sha
      }
    });
    const gates = await quality.getGateStatuses({
      github,
      context: createContext(),
      sha: pr.head.sha
    });
    expect(gates.lint.state).toBe('error');
    expect(github.qualityStatuses(pr.head.sha)[0].state).toBe('pending');
    expect(core.summaryText).toContain('### pr-quality: pending');
  });

  it('works when dispatched by hand without a gate', async () => {
    const pr = makePR({ number: 20, branch: BRANCH });
    const github = createGitHub({ pulls: [pr] });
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
    await runScript(script, {
      github,
      env: { PR_NUMBER: '20', GATE: '', GATE_RESULT: '', GATE_SHA: '' }
    });
    expect(github.qualityStatuses(pr.head.sha)[0].state).toBe('success');
  });
});

describe('verdict.yml watchdog', () => {
  const wf = loadWorkflow('verdict.yml');
  const script = getScript(
    'verdict.yml',
    'verdict',
    'Publish pr-quality status'
  );

  it('runs hourly with a configurable staleness', () => {
    expect(wf.on.schedule).toEqual([{ cron: '0 * * * *' }]);
    expect(
      wf.jobs.verdict.steps.find((s) => s.name === 'Publish pr-quality status')
        .env.STALE_VERDICT_MINUTES
    ).toBe("${{ vars.STALE_VERDICT_MINUTES || '30' }}");
  });

  it('sweeps stalled PRs when started without a PR number', async () => {
    const pr = makePR({ number: 20, branch: BRANCH });
    const github = createGitHub({ pulls: [pr] });
    const { core } = await runScript(script, {
      github,
      context: createContext({ eventName: 'schedule' }),
      env: {
        PR_NUMBER: '',
        GATE: '',
        GATE_RESULT: '',
        GATE_SHA: '',
        STALE_VERDICT_MINUTES: '30'
      }
    });
    expect(core.summaryText).toContain('### pr-quality watchdog');
    expect(core.summaryText).toContain('No stalled PRs.');
  });

  it('prunes all older successful scheduled sweeps', async () => {
    const cleanup = wf.jobs.verdict.steps.find(
      (step) => step.name === 'Prune old successful sweeps'
    );
    expect(cleanup.if).toBe(
      "github.event_name == 'schedule' && !inputs.pr_number"
    );
    const context = createContext({ eventName: 'schedule', runId: 60 });
    const sweep = (id, overrides = {}) => ({
      id,
      run_number: id,
      event: 'schedule',
      status: 'completed',
      conclusion: 'success',
      ...overrides
    });
    const runs = [
      ...Array.from({ length: 55 }, (_, i) => sweep(i + 1)),
      sweep(56, { conclusion: 'failure' }),
      sweep(57, { event: 'workflow_dispatch' }),
      sweep(58, { status: 'in_progress', conclusion: null }),
      sweep(60)
    ];
    const github = createGitHub();
    const list = vi.fn().mockResolvedValue({ data: { workflow_runs: runs } });
    const remove = vi.fn().mockResolvedValue({});
    github.rest.actions.listWorkflowRuns = list;
    github.rest.actions.deleteWorkflowRun = remove;
    await runScript(cleanup.with.script, { github, context });

    expect(list).toHaveBeenCalledWith({
      ...context.repo,
      workflow_id: 'verdict.yml',
      event: 'schedule',
      status: 'success',
      per_page: 100
    });
    expect(remove.mock.calls.map(([args]) => args.run_id)).toEqual([
      ...Array.from({ length: 55 }, (_, i) => 55 - i)
    ]);
  });
});
