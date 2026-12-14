const { createHash } = require('node:crypto');
const delivery = require('./delivery.cjs');
const { approvalFor } = delivery;

const READY = 'ready-for-agent';
const COPILOT = 'copilot-swe-agent[bot]';
const isAgent = (login) => /^(copilot|copilot-swe-agent)(\[bot\])?$/i.test(login);
const isReady = (issue) => issue.labels.some(({ name }) => name === READY);
const hasAgent = (issue) => issue.assignees.some(({ login }) => isAgent(login));
const blockers = (issue) => issue.labels.map(l => l.name).filter(name => ['needs-info', 'needs-planning', 'needs-approval'].includes(name));
const digest = (issue, ...bindings) => createHash('sha256').update(JSON.stringify([issue.number, issue.title, issue.body, ...bindings])).digest('hex');

// Issue Forms use ### headings; conversational intake uses ##. Never silently
// drop an unnumbered condition or accept duplicate IDs as independent evidence.
function criteria(body) {
  const lines = (body || '').split(/\r?\n/);
  const headings = lines.flatMap((line, i) => /^#{2,3}\s+Acceptance criteria\s*$/i.test(line) ? [i] : []);
  if (headings.length !== 1) return [];
  const ids = [];
  for (const line of lines.slice(headings[0] + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    if (!line.trim()) continue;
    const match = /^\s*[-*]\s+\[[ xX]\]\s+(AC[1-9]\d*):\s+\S/.exec(line);
    if (!match || ids.includes(match[1])) return [];
    ids.push(match[1]);
  }
  return ids;
}

// Bind consent to the label event and dependency identities, not their mutable
// states. A merge can unlock work; edits, relabeling or removing a blocker cannot.
async function eligibility({ github, context, issue }) {
  const { repository } = await github.graphql(`query($owner:String!, $repo:String!, $number:Int!) {
    repository(owner:$owner, name:$repo) {
      issue(number:$number) {
        subIssuesSummary { total }
        issueDependenciesSummary { totalBlockedBy }
        timelineItems(last:100, itemTypes:[LABELED_EVENT, UNLABELED_EVENT]) {
          nodes {
            ... on LabeledEvent { id actor { __typename login } label { name } }
            ... on UnlabeledEvent { id label { name } }
          }
        }
        blockedBy(first:100) {
          nodes {
            id number state stateReason repository { nameWithOwner }
            timelineItems(last:1, itemTypes:[CLOSED_EVENT]) {
              nodes { ... on ClosedEvent { closer {
                ... on PullRequest { merged baseRefName repository { nameWithOwner } }
              } } }
            }
          }
        }
      }
    }
  }`, { ...context.repo, number: issue.number });
  const live = repository.issue;
  if (live.subIssuesSummary.total) throw new Error('Tracking parents cannot be assigned. Approve the individual sub-issues.');
  const approval = live.timelineItems.nodes.findLast(e => e?.label?.name === READY);
  if (!approval?.id || approval.actor?.__typename !== 'User') {
    throw new Error('Cannot verify the current human approval. Reapply ready-for-agent.');
  }
  const dependencies = live.blockedBy.nodes;
  const repo = `${context.repo.owner}/${context.repo.repo}`;
  const branch = context.payload.repository.default_branch;
  if (dependencies.length !== live.issueDependenciesSummary.totalBlockedBy ||
      dependencies.some(d => !d?.id || d.repository.nameWithOwner !== repo)) {
    throw new Error('Cannot verify every prerequisite in this repository. Resolve external or inaccessible dependencies before approval.');
  }
  const waiting = dependencies.filter(d => {
    const pr = d.timelineItems.nodes[0]?.closer;
    return d.state !== 'CLOSED' || d.stateReason !== 'COMPLETED' ||
      !pr?.merged || pr.baseRefName !== branch || pr.repository.nameWithOwner !== repo;
  }).map(d => `#${d.number}`);
  return {
    approver: approval.actor.login,
    hash: digest(issue, branch, approval.id, dependencies.map(d => d.id).sort()),
    waiting
  };
}

async function currentIssue({ github, context, number }) {
  const { issue, label } = context.payload;
  const labeled = context.payload.action === 'labeled';
  if (labeled && (label.name !== READY || number !== issue.number)) return;
  if (!labeled && context.payload.action !== 'closed' && context.eventName !== 'workflow_dispatch') return;
  const { data: live } = await github.rest.issues.get({ ...context.repo, issue_number: number });
  if (live.pull_request || live.state !== 'open' || !isReady(live)) return;
  if (labeled && digest(live) !== digest(issue)) throw new Error('Issue changed after labeling. Review and reapply ready-for-agent.');
  const unresolved = blockers(live);
  if (unresolved.length) throw new Error(`Resolve ${unresolved.join(', ')} and reapply ready-for-agent.`);
  return live;
}

async function approve({ github, context, core, number = context.payload.issue.number, attempt = 1 }) {
  const { sender, action } = context.payload;
  const issue = await currentIssue({ github, context, number });
  if (!issue) return core.notice('No open issue with an active approval.');
  if (!criteria(issue.body).length) {
    throw new Error('Add an Acceptance criteria section with one "- [ ] AC1: outcome" per line, then reapply ready-for-agent.');
  }
  const { hash, approver, waiting } = await eligibility({ github, context, issue });
  if (action === 'labeled' && (sender.type !== 'User' || sender.login !== approver)) {
    throw new Error('Label author changed. Review and reapply ready-for-agent.');
  }
  const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: approver });
  if (!['admin', 'maintain', 'write'].includes(data.permission)) {
    throw new Error('Applying ready-for-agent requires repository write access. Have a maintainer reapply it.');
  }
  const stage = waiting.length ? 'Waiting for prerequisites' : hasAgent(issue) ? 'Copilot already assigned' : 'Assigning Copilot';
  const next = waiting.length ? `Waiting for closing PRs to merge into the default branch: ${waiting.join(', ')}. ForgeFlow rechecks on completion.` :
    'Watch for the implementation PR. Approve Actions runs if GitHub asks.';
  if (await approvalFor({ github, context, issue }) !== hash) {
    if (action !== 'labeled' || attempt !== 1) {
      throw new Error('Approval missing or changed. Review and reapply ready-for-agent.');
    }
    await github.rest.issues.createComment({
      ...context.repo, issue_number: issue.number,
      body: delivery.render(`<!-- forgeflow:approved:${hash} -->\n**Implementation approved** by @${approver}. Changes to the issue or dependencies require renewed approval.`, stage, next)
    });
  } else if (!hasAgent(issue)) {
    await delivery.update({ github, context, issue, hash, core }, stage, next);
  }
  if (waiting.length) return core.notice(`Waiting on delivery of ${waiting.join(', ')}.`);
  if (hasAgent(issue)) return core.notice('Copilot is already assigned. Recheck the linked PR after any change to approval.');
  core.setOutput('hash', hash);
  core.setOutput('assign', 'true');
}

async function assign({ github, context, core, number = context.payload.issue.number, hash }) {
  const issue = await currentIssue({ github, context, number });
  if (!issue || hasAgent(issue)) return core.notice('Assignment no longer needed.');
  const live = await eligibility({ github, context, issue });
  if (live.hash !== hash || live.waiting.length) throw new Error('Approval or dependency state changed before assignment. Review and reapply ready-for-agent.');
  const { owner, repo } = context.repo;
  const { data } = await github.request('POST /repos/{owner}/{repo}/issues/{issue_number}/assignees', {
    owner, repo, issue_number: issue.number,
    assignees: [COPILOT],
    agent_assignment: {
      target_repo: `${owner}/${repo}`,
      base_branch: context.payload.repository.default_branch,
      custom_instructions: `Implement only the approved issue. Include "Closes #${issue.number}" in the PR description. Map each AC ID to evidence and follow the PR template's Review guide policy. Do not edit the issue or its criteria. Report unrelated discoveries separately without fixing them. Stop for approval if the required scope expands.`
    }
  });
  if (!hasAgent(data)) throw new Error('GitHub did not assign Copilot. Check cloud agent availability and COPILOT_ASSIGNMENT_TOKEN permissions.');
  core.notice(`Assigned Copilot to issue #${issue.number}.`);
}

// Only resume a recorded dependency wait. A removed assignee or failed native
// assignment is a human decision, not a reason to start a new session hourly.
async function resumeWaiting({ github, context, core }) {
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    ...context.repo, labels: READY, state: 'open', per_page: 100
  });
  for (const issue of issues) {
    if (issue.pull_request || hasAgent(issue) || blockers(issue).length) continue;
    const args = { github, context, core, issue };
    try {
      const comment = await delivery.approval(args);
      if (!comment?.body.includes(delivery.waitingMarker)) continue;
      const { hash, waiting } = await eligibility(args);
      if (!comment.body.startsWith(`<!-- forgeflow:approved:${hash} -->`)) {
        await delivery.update(args, 'Approval expired', 'Review the changed issue and dependencies, then reapply ready-for-agent.');
      } else if (!waiting.length) {
        await github.rest.actions.createWorkflowDispatch({
          ...context.repo, workflow_id: 'issue-assign-copilot.yml', ref: context.payload.repository.default_branch,
          inputs: { issue_number: String(issue.number) }
        });
      }
    } catch (error) {
      core.warning(`Cannot resume issue #${issue.number}: ${error.message}`);
    }
  }
}

async function issueChanged({ github, context, core }) {
  const { issue, action } = context.payload;
  const args = { github, context, core, issue };
  const hash = await approvalFor(args);
  if (!hash) return;
  const { repository } = await github.graphql(`query($owner:String!, $repo:String!, $number:Int!) {
    repository(owner:$owner, name:$repo) {
      issue(number:$number) {
        closedByPullRequestsReferences(first:100) {
          nodes { number headRefOid repository { nameWithOwner } }
          pageInfo { hasNextPage }
        }
        timelineItems(last:1, itemTypes:[CLOSED_EVENT]) {
          nodes { ... on ClosedEvent { closer { ... on PullRequest {
            number merged baseRefName headRefOid repository { nameWithOwner }
          } } } }
        }
      }
    }
  }`, { ...context.repo, number: issue.number });
  const repo = `${context.repo.owner}/${context.repo.repo}`;
  const links = repository.issue.closedByPullRequestsReferences;
  const { reconcile } = require('./acceptance.cjs');
  for (const pr of links.nodes) {
    if (pr.repository.nameWithOwner === repo) {
      await reconcile({ ...args, prNumber: pr.number, headSha: pr.headRefOid });
    }
  }
  if (links.pageInfo.hasNextPage) core.setFailed('Too many closing PRs; review remaining links manually.');
  const closer = repository.issue.timelineItems.nodes[0]?.closer;
  const { data: live } = await github.rest.issues.get({ ...context.repo, issue_number: issue.number });
  if (action === 'closed' && live.state === 'closed') {
    if (closer?.merged && closer.repository.nameWithOwner === repo && closer.baseRefName === context.payload.repository.default_branch) {
      await delivery.update({ ...args, hash, pr: { number: closer.number, head: { sha: closer.headRefOid } } },
        'Merged into the default branch', 'No further action.');
    } else {
      await delivery.update({ ...args, hash }, 'Closed without verified delivery', 'Check the closing PR before relying on this prerequisite.');
    }
  } else if (live.state === 'open' && (!isReady(live) || blockers(live).length || (await eligibility({ ...args, issue: live })).hash !== hash)) {
    await delivery.update({ ...args, hash }, 'Approval expired', 'Resolve blockers, review the issue, reapply ready-for-agent and recheck the PR.');
  }
}

module.exports = { approve, assign, approvalFor, blockers, criteria, digest, eligibility, isAgent, isReady, resumeWaiting, issueChanged };
