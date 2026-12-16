// Test harness for the PR lifecycle workflows.
//
// Inline `actions/github-script` blocks are extracted from the workflow YAML and executed
// against an in-memory fake of the GitHub REST API, so scenarios exercise the exact code
// that runs in Actions (`${{ }}` expressions are replaced by the `env` passed in).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..'
);
export const WORKFLOWS_DIR = path.join(ROOT, '.github', 'workflows');
export const SCRIPTS_DIR = path.join(ROOT, '.github', 'scripts');

const nodeRequire = createRequire(import.meta.url);
// Validate the installed definition, but keep scenario inputs stable when a
// maintainer changes a label, a threshold or the operating mode.
const factory = nodeRequire(path.join(SCRIPTS_DIR, 'factory.cjs'));
export const scenarioDefinition = `---
version: 1
factory: { name: Example, autonomy: autonomous }
intake: { auto-triage: true, auto-classify: true, conversational-clarification: true }
delegation:
  trusted-authors: [write, maintain, admin]
  types: [feat, bug, docs, refactor, perf, test, build, ci, chore]
  complexity: [small, medium]
  risk: [low, medium]
  require-human-approval:
    - authentication
    - authorization
    - payments
    - infrastructure
    - database-migrations
    - customer-data
    - security
    - factory
labels: { clarification: needs-clarification, planning: needs-planning, approval: needs-approval, authorized: agent-approved }
contracts:
  issues:
    non-implementation: [investigation, question]
    required: [Expected outcome, Scope, Acceptance criteria]
    types:
      feat: [Problem]
      bug: [Steps to reproduce, Actual behavior]
      docs: [Problem, Audience]
      refactor: [Problem, Behavior to preserve]
      perf: [Problem, Current measurement, Behavior to preserve]
      test: [Problem]
      build: [Problem, Behavior to preserve]
      ci: [Problem, Behavior to preserve]
      chore: [Problem, Behavior to preserve]
  pull-requests:
    required: [Summary, Verification]
conventions:
  branches:
    allowed-prefixes: [feat, fix, docs, test, refactor, chore, ci, sample, copilot]
  commits: { conventional: true }
  pull-requests:
    conventional-title: true
    require-linked-issue: true
    require-acceptance-evidence: true
    require-review-guide: true
quality:
  coverage-threshold: 80
  max-complexity: 12
  max-depth: 4
reviewability: { preferred-lines: 200, justification-above: 400, approval-above: 800 }
remediation: { enabled: true, max-attempts: 1 }
---`;
factory.policy = factory.parseFactory(scenarioDefinition);
export const quality = nodeRequire(path.join(SCRIPTS_DIR, 'pr-quality.cjs'));
export const remediation = nodeRequire(
  path.join(SCRIPTS_DIR, 'remediation.cjs')
);

export const OWNER = 'octo';
export const REPO = 'demo';
export const DEFAULT_BRANCH = 'main';

// ---------------------------------------------------------------------------
// Workflow files
// ---------------------------------------------------------------------------

export function readWorkflow(file) {
  return fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
}

export function loadWorkflow(file) {
  return parse(readWorkflow(file));
}

/** Frontmatter of a gh-aw agent (`.md`) workflow. */
export function loadAgentFrontmatter(file) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readWorkflow(file));
  if (!match) throw new Error(`No frontmatter in ${file}`);
  return parse(match[1]);
}

/** Natural-language prompt (markdown body) of a gh-aw agent workflow. */
export function loadAgentBody(file) {
  return readWorkflow(file).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
}

export function listWorkflowFiles(predicate = () => true) {
  return fs.readdirSync(WORKFLOWS_DIR).filter(predicate).sort();
}

export function getStep(file, jobId, stepName) {
  const job = loadWorkflow(file).jobs[jobId];
  if (!job) throw new Error(`Job '${jobId}' not found in ${file}`);
  const step = (job.steps || []).find((s) => s.name === stepName);
  if (!step) {
    throw new Error(`Step '${stepName}' not found in ${file}#${jobId}`);
  }
  return step;
}

export function getScript(file, jobId, stepName) {
  const script = getStep(file, jobId, stepName).with?.script;
  if (!script) throw new Error(`Step '${stepName}' in ${file} has no script`);
  return script;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let prSeq = 0;
let shaSeq = 0;
export const nextSha = () =>
  (0xa000000 + ++shaSeq).toString(16).padEnd(40, '0');

export function makePR({
  number,
  branch = 'feat/sample',
  base = DEFAULT_BRANCH,
  title = 'feat(app): add sample feature',
  body = 'Adds the sample feature with tests and documentation.',
  labels = [],
  sha,
  state = 'open',
  draft = false
} = {}) {
  const n = number ?? 100 + ++prSeq;
  return {
    number: n,
    title,
    body,
    state,
    draft,
    labels: labels.map((name) => ({ name })),
    head: { ref: branch, sha: sha ?? nextSha() },
    base: { ref: base },
    node_id: `PR_node_${n}`,
    html_url: `https://github.com/${OWNER}/${REPO}/pull/${n}`
  };
}

export function makeRun({
  id,
  workflow,
  branch,
  event = 'workflow_dispatch',
  status = 'completed',
  conclusion = 'success',
  jobs = [],
  title,
  head_sha
}) {
  return {
    id,
    workflow_id: workflow,
    display_title: title ?? workflow,
    head_branch: branch,
    head_sha,
    event,
    status,
    conclusion,
    html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/${id}`,
    jobs
  };
}

/** An active gh-aw agent run; `phase` is how far it got. */
export function makeAgentRun({ id, workflow, branch, phase = 'agent' }) {
  const jobs = {
    queued: [],
    agent: [
      { name: 'activation', status: 'completed' },
      { name: 'agent', status: 'in_progress' },
      { name: 'conclusion', status: 'queued' }
    ],
    conclusion: [
      { name: 'activation', status: 'completed' },
      { name: 'agent', status: 'completed' },
      { name: 'safe_outputs', status: 'completed' },
      { name: 'conclusion', status: 'in_progress' }
    ]
  }[phase];
  return makeRun({
    id,
    workflow,
    branch,
    status: phase === 'queued' ? 'queued' : 'in_progress',
    conclusion: null,
    jobs
  });
}

// ---------------------------------------------------------------------------
// Fake GitHub API
// ---------------------------------------------------------------------------

const clone = (value) => JSON.parse(JSON.stringify(value));
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });

export function createGitHub(initial = {}) {
  const state = {
    pulls: [],
    comments: [],
    statuses: {},
    runs: [],
    dispatches: [],
    graphql: [],
    deletedRefs: [],
    merges: [],
    commits: {},
    token: 'github-token',
    mergeErrors: {},
    missingWorkflows: [],
    dispatchError: null,
    addLabelError: null,
    calls: [],
    ...clone(initial)
  };

  const findPull = (number) =>
    state.pulls.find((p) => p.number === Number(number));
  const record = (name, fn) =>
    async function (args = {}) {
      state.calls.push({ name, args: clone(args) });
      return fn(args);
    };

  const rest = {
    pulls: {
      get: record('pulls.get', async ({ pull_number }) => {
        const pr = findPull(pull_number);
        if (!pr) throw notFound();
        return { data: clone(pr) };
      }),
      list: record(
        'pulls.list',
        async ({ state: st = 'open', head, base }) => ({
          data: clone(
            state.pulls.filter(
              (p) =>
                (st === 'all' || p.state === st) &&
                (!head || `${OWNER}:${p.head.ref}` === head) &&
                (!base || p.base.ref === base)
            )
          )
        })
      ),
      create: record(
        'pulls.create',
        async ({ head, base, title, body, draft = false }) => {
          const pr = makePR({ branch: head, base, title, body, draft });
          state.pulls.push(pr);
          return { data: clone(pr) };
        }
      ),
      merge: record(
        'pulls.merge',
        async ({ pull_number, merge_method, commit_title, commit_message }) => {
          if (state.mergeErrors[pull_number]) {
            throw Object.assign(new Error(state.mergeErrors[pull_number]), {
              status: 405
            });
          }
          const pr = findPull(pull_number);
          if (!pr) throw notFound();
          if (pr.mergeable === false) {
            throw Object.assign(new Error('Pull Request is not mergeable'), {
              status: 405
            });
          }
          if (pr.draft) {
            throw Object.assign(new Error('Pull Request is still a draft'), {
              status: 405
            });
          }
          const sha = nextSha();
          pr.state = 'closed';
          pr.merged = true;
          pr.merged_at = new Date().toISOString();
          const parent = state.pulls.find(
            (p) => p.state === 'open' && p.head.ref === pr.base.ref
          );
          state.commits[sha] = {
            message: [commit_title, commit_message]
              .filter(Boolean)
              .join('\n\n'),
            parents: parent ? [parent.head.sha] : []
          };
          if (parent) parent.head.sha = sha;
          state.merges.push({
            number: pr.number,
            merge_method,
            commit_title,
            commit_message,
            sha,
            token: state.token
          });
          return { data: { sha, merged: true } };
        }
      ),
      update: record(
        'pulls.update',
        async ({ pull_number, state: st, body, title }) => {
          const pr = findPull(pull_number);
          if (!pr) throw notFound();
          if (st) pr.state = st;
          if (body !== undefined) pr.body = body;
          if (title !== undefined) pr.title = title;
          return { data: clone(pr) };
        }
      ),
      createReplyForReviewComment: record(
        'pulls.createReplyForReviewComment',
        async ({ pull_number, comment_id, body }) => {
          (state.reviewReplies ||= []).push({ pull_number, comment_id, body });
          return { data: {} };
        }
      ),
      // Seed `state.reviews[prNumber] = [{ user: { login }, state, submitted_at }]` and
      // `state.requestedReviewers[prNumber] = [login]`.
      listReviews: record('pulls.listReviews', async ({ pull_number }) => ({
        data: clone(state.reviews?.[pull_number] || [])
      })),
      listRequestedReviewers: record(
        'pulls.listRequestedReviewers',
        async ({ pull_number }) => ({
          data: {
            users: (state.requestedReviewers?.[pull_number] || []).map(
              (login) => ({ login })
            ),
            teams: []
          }
        })
      )
    },
    issues: {
      listEventsForTimeline: async () => ({ data: [] }),
      listForRepo: record('issues.listForRepo', async () => ({
        data: clone(state.issues || [])
      })),
      listLabelsOnIssue: record(
        'issues.listLabelsOnIssue',
        async ({ issue_number }) => ({
          data: clone(findPull(issue_number)?.labels || [])
        })
      ),
      addLabels: record(
        'issues.addLabels',
        async ({ issue_number, labels }) => {
          if (state.addLabelError) throw new Error(state.addLabelError);
          const pr = findPull(issue_number);
          for (const name of labels) {
            if (!pr.labels.some((l) => l.name === name))
              pr.labels.push({ name });
          }
          return { data: clone(pr.labels) };
        }
      ),
      removeLabel: record(
        'issues.removeLabel',
        async ({ issue_number, name }) => {
          const pr = findPull(issue_number);
          const index = pr ? pr.labels.findIndex((l) => l.name === name) : -1;
          if (index < 0) throw notFound();
          pr.labels.splice(index, 1);
          return { data: clone(pr.labels) };
        }
      ),
      createComment: record(
        'issues.createComment',
        async ({ issue_number, body }) => {
          const comment = {
            id: state.comments.length + 1,
            issue_number,
            body,
            user: { login: 'github-actions[bot]' }
          };
          state.comments.push(comment);
          return { data: clone(comment) };
        }
      ),
      updateComment: record(
        'issues.updateComment',
        async ({ comment_id, body }) => {
          const comment = state.comments.find((c) => c.id === comment_id);
          if (!comment) throw notFound();
          comment.body = body;
          return { data: clone(comment) };
        }
      ),
      listComments: record('issues.listComments', async ({ issue_number }) => ({
        data: clone(
          state.comments.filter((c) => c.issue_number === issue_number)
        )
      }))
    },
    actions: {
      getWorkflowRun: record('actions.getWorkflowRun', async ({ run_id }) => {
        const run = state.runs.find((r) => r.id === Number(run_id));
        if (!run) throw notFound();
        return { data: clone(run) };
      }),
      listWorkflowRuns: record(
        'actions.listWorkflowRuns',
        async ({ workflow_id, branch, event }) => {
          if (state.missingWorkflows.includes(workflow_id)) throw notFound();
          return {
            data: {
              workflow_runs: clone(
                state.runs.filter(
                  (r) =>
                    r.workflow_id === workflow_id &&
                    (!branch || r.head_branch === branch) &&
                    (!event || r.event === event)
                )
              )
            }
          };
        }
      ),
      listJobsForWorkflowRun: record(
        'actions.listJobsForWorkflowRun',
        async ({ run_id }) => ({
          data: {
            jobs: clone(state.runs.find((r) => r.id === run_id)?.jobs || [])
          }
        })
      ),
      createWorkflowDispatch: record(
        'actions.createWorkflowDispatch',
        async (args) => {
          if (state.dispatchError) throw new Error(state.dispatchError);
          state.dispatches.push(clone(args));
          return { data: {} };
        }
      )
    },
    repos: {
      // Commits are `state.commits[sha] = { message, parents }`; history follows first parents.
      compareCommitsWithBasehead: record(
        'repos.compareCommitsWithBasehead',
        async ({ basehead }) => {
          const [base, head] = basehead.split('...');
          const commits = [];
          let sha = head;
          while (sha && sha !== base) {
            const commit = state.commits[sha];
            if (!commit) {
              return {
                data: { status: 'diverged', commits: clone(commits) }
              };
            }
            commits.unshift({ sha, commit: { message: commit.message } });
            sha = commit.parents[0];
          }
          if (!sha) return { data: { status: 'diverged', commits: [] } };
          return {
            data: {
              status: commits.length ? 'ahead' : 'identical',
              commits: clone(commits)
            }
          };
        }
      ),
      getCommit: record('repos.getCommit', async ({ ref }) => {
        const commit = state.commits[ref];
        if (!commit) throw notFound();
        return {
          data: {
            sha: ref,
            commit: { message: commit.message },
            parents: commit.parents.map((p) => ({ sha: p }))
          }
        };
      }),
      getCombinedStatusForRef: record(
        'repos.getCombinedStatusForRef',
        async ({ ref }) => ({
          data: { statuses: clone(state.statuses[ref] || []) }
        })
      ),
      // Newest first, like the combined status API.
      createCommitStatus: record('repos.createCommitStatus', async (args) => {
        const { sha, context, state: st, description, target_url } = args;
        (state.statuses[sha] ||= []).unshift({
          id: state.statuses[sha].length + 1,
          context,
          state: st,
          description,
          target_url,
          updated_at: new Date().toISOString()
        });
        return { data: clone(state.statuses[sha][0]) };
      })
    },
    git: {
      deleteRef: record('git.deleteRef', async ({ ref }) => {
        state.deletedRefs.push(ref);
        return { data: {} };
      })
    }
  };

  const client = {
    rest,
    state,
    async paginate(method, args) {
      const { data } = await method(args);
      if (Array.isArray(data)) return data;
      return data.workflow_runs || data.jobs || data.statuses || [];
    },
    async graphql(query, variables) {
      state.graphql.push({ query, variables });
      if (query.includes('markPullRequestReadyForReview')) {
        const pr = state.pulls.find((p) => p.node_id === variables.id);
        if (pr) pr.draft = false;
      }
      // Review threads are `state.reviewThreads[prNumber] = [{ id, isResolved, isOutdated, path,
      // line, comments: [{ databaseId, body, author }] }]`.
      if (query.includes('reviewThreads')) {
        const threads = (state.reviewThreads || {})[variables.number] || [];
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: threads.map((t) => ({
                  isResolved: false,
                  isOutdated: false,
                  line: null,
                  ...clone(t),
                  comments: {
                    nodes: t.comments.map((c) => ({
                      url: `https://github.com/${OWNER}/${REPO}/pull/${variables.number}#discussion_r${c.databaseId}`,
                      ...clone(c),
                      author: { login: c.author }
                    }))
                  }
                }))
              }
            }
          }
        };
      }
      if (query.includes('resolveReviewThread')) {
        for (const threads of Object.values(state.reviewThreads || {})) {
          const thread = threads.find((t) => t.id === variables.id);
          if (thread) thread.isResolved = true;
        }
      }
      return {};
    },
    pr: findPull,
    calls: (name) => state.calls.filter((c) => c.name === name),
    labels: (number) => findPull(number).labels.map((l) => l.name),
    comments: (number) =>
      state.comments
        .filter((c) => c.issue_number === number)
        .map((c) => c.body),
    qualityStatuses: (sha) =>
      (state.statuses[sha] || []).filter(
        (s) => s.context === quality.STATUS_CONTEXT
      )
  };

  // Client authenticated with another token (`getOctokit(token)`): same fake, calls record `state.token`.
  const withToken = (token, api) =>
    Object.fromEntries(
      Object.entries(api).map(([key, value]) => [
        key,
        typeof value === 'function'
          ? async (args) => {
              const previous = state.token;
              state.token = token;
              try {
                return await value(args);
              } finally {
                state.token = previous;
              }
            }
          : withToken(token, value)
      ])
    );
  client.as = (token) => ({ ...client, rest: withToken(token, rest) });
  return client;
}

/** Store a `pr-quality` status for the PR's current revision, as the pipeline does. */
export async function seedQualityStatus(github, pr, state, summary = 'seeded') {
  const rev = quality.revision(pr);
  await quality.setQualityStatus({
    github,
    context: createContext(),
    sha: pr.head.sha,
    state,
    summary,
    rev,
    targetUrl: 'https://github.com/octo/demo/actions/runs/1'
  });
  return rev;
}

// ---------------------------------------------------------------------------
// Actions runtime fakes
// ---------------------------------------------------------------------------

export function createContext({
  eventName = 'workflow_dispatch',
  ref = `refs/heads/${DEFAULT_BRANCH}`,
  runId = 9000,
  payload = {}
} = {}) {
  return {
    eventName,
    ref,
    runId,
    serverUrl: 'https://github.com',
    repo: { owner: OWNER, repo: REPO },
    payload: { repository: { default_branch: DEFAULT_BRANCH }, ...payload }
  };
}

export function createCore() {
  const core = {
    outputs: {},
    failed: [],
    warnings: [],
    notices: [],
    infos: [],
    summaryText: '',
    setOutput: (name, value) => {
      core.outputs[name] = String(value);
    },
    setFailed: (message) => core.failed.push(String(message)),
    warning: (message) => core.warnings.push(String(message)),
    notice: (message) => core.notices.push(String(message)),
    info: (message) => core.infos.push(String(message)),
    summary: {
      addRaw(text) {
        core.summaryText += text;
        return core.summary;
      },
      async write() {
        return core.summary;
      }
    }
  };
  return core;
}

export function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wf-test-'));
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const MAX_SLEEPS = 1000;

// Map `${GITHUB_WORKSPACE}/.github/scripts/x.cjs` and `.gate-scripts/...` to the repo copy.
function scriptRequire(id) {
  const match = /\.github[\\/]scripts[\\/]([\w.-]+\.cjs)$/.exec(id);
  return nodeRequire(match ? path.join(SCRIPTS_DIR, match[1]) : id);
}

/**
 * Run a github-script body the way actions/github-script does.
 * `setTimeout` resolves immediately; `onSleep(ms, count)` lets a test change the world
 * between polls (e.g. finish a pipeline run).
 */
export async function runScript(
  script,
  {
    github,
    context = createContext(),
    core = createCore(),
    env = {},
    onSleep
  } = {}
) {
  const saved = {};
  const vars = {
    GITHUB_WORKSPACE: ROOT,
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: undefined,
    ...env
  };
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  const sleeps = [];
  const fakeTimeout = (callback, ms) => {
    sleeps.push(ms);
    if (sleeps.length > MAX_SLEEPS) throw new Error('Polling loop never ended');
    if (onSleep) onSleep(ms, sleeps.length);
    callback();
    return 0;
  };
  try {
    const fn = new AsyncFunction(
      'require',
      'github',
      'context',
      'core',
      'setTimeout',
      'getOctokit',
      script
    );
    const getOctokit = (token) => github.as(token);
    const result = await fn(
      scriptRequire,
      github,
      context,
      core,
      fakeTimeout,
      getOctokit
    );
    return { result, core, github, sleeps };
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
