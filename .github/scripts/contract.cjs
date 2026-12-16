const { createHash } = require('node:crypto');
const delivery = require('./delivery.cjs');
const { approvalFor } = delivery;

const { policy, types, labelCatalog } = require('./factory.cjs');
const { sections, placeholder } = require('./sections.cjs');
const { authorized: READY, clarification, planning, approval } = policy.labels;
const COPILOT = 'copilot-swe-agent[bot]';
const isAgent = (login) => /^(copilot|copilot-swe-agent)(\[bot\])?$/i.test(login);
const isReady = (issue) => issue.labels.some(({ name }) => name.toLowerCase() === READY);
const hasAgent = (issue) => issue.assignees.some(({ login }) => isAgent(login));
async function isAgentPR({ github, context, pr }) {
  if (isAgent(pr.user?.login)) return true;
  if (pr.head.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}`) return false;
  // Native assignment can credit the human requester as PR author.
  const events = await github.paginate(github.rest.issues.listEventsForTimeline, {
    ...context.repo, issue_number: pr.number, per_page: 100
  });
  return events.some(e => e.event === 'copilot_work_started' && e.performed_via_github_app?.slug === 'copilot-swe-agent');
}
const blockers = (issue) => issue.labels.map(l => l.name.toLowerCase()).filter(name => [clarification, planning, approval].includes(name));
const digest = (issue, ...bindings) => createHash('sha256').update(JSON.stringify([issue.number, issue.title, issue.body, ...bindings])).digest('hex');

function classification(issue) {
  return types.filter(type => issue.labels.some(l => l.name.toLowerCase() === type));
}

function criteria(body) {
  return criterionIds(sections(body, { issue: true }).field('Acceptance criteria'));
}

function criterionIds(checklist) {
  const ids = [];
  for (const line of checklist.split('\n')) {
    if (!line.trim()) continue;
    const match = /^\s*[-*]\s+\[[ xX]\]\s+(AC[1-9]\d*):\s+(\S.*)$/.exec(line);
    if (!match || placeholder.test(match[2].trim()) || ids.includes(match[1])) return [];
    ids.push(match[1]);
  }
  return ids;
}

function implementation(issue, type, rules = policy.contracts.issues) {
  const labels = classification(issue);
  if (labels.length > 1 || (type && labels.length && labels[0] !== type)) {
    return { error: 'Resolve conflicting classification labels.' };
  }
  type ??= labels[0];
  if (!Object.hasOwn(rules.types, type)) {
    return { error: `Choose one implementation label: ${Object.keys(rules.types).join(', ')}.` };
  }
  const { field } = sections(issue.body, { issue: true });
  const ids = criterionIds(field('Acceptance criteria'));
  const missing = [...rules.required, ...rules.types[type]].filter(name =>
    name === 'Acceptance criteria' ? !ids.length : !field(name));
  if (missing.length) {
    const hint = ids.length ? '' : ' Use one "- [ ] AC1: outcome" per criterion.';
    return { error: `Complete these sections: ${missing.join(', ')}.${hint}` };
  }
  return { ids };
}

// Bind consent to the label event and dependency identities, not their mutable
// states. A merge can unlock work; edits, relabeling or removing a blocker cannot.
async function relationships({ github, context, issue }) {
  const { repository } = await github.graphql(`query($owner:String!, $repo:String!, $number:Int!) {
    repository(owner:$owner, name:$repo) {
      issue(number:$number) {
        subIssuesSummary { total }
        editor { login }
        closedByPullRequestsReferences(first:1) { nodes { number } }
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
  return repository.issue;
}

async function trustedAuthor({ github, context, issue }) {
  if (issue.user?.type !== 'User' || !issue.user.login) return false;
  const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: issue.user.login });
  const role = ['admin', 'maintain', 'write'].includes(data.role_name) ? data.role_name : data.permission;
  return policy.delegation['trusted-authors'].includes(role);
}

function dependencyIds(live) {
  return live.blockedBy.nodes.map(d => d?.id).sort();
}

async function eligibility({ github, context, issue }) {
  const live = await relationships({ github, context, issue });
  if (live.subIssuesSummary.total) throw new Error('Tracking parents cannot be assigned. Approve the individual sub-issues.');
  const approval = live.timelineItems.nodes.findLast(e => e?.label?.name.toLowerCase() === READY);
  const automatic = approval?.actor?.__typename === 'Bot' && /^github-actions(\[bot\])?$/.test(approval.actor.login);
  if (!approval?.id || (automatic && (!issue.user?.login || (live.editor && live.editor.login !== issue.user.login))) ||
      (!automatic && approval.actor?.__typename !== 'User')) {
    throw new Error(`Cannot verify the current approval. Reapply ${READY}.`);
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
  const ids = dependencyIds(live);
  const blockerNames = [clarification, planning, policy.labels.approval, ...types];
  if (automatic) blockerNames.push(...labelCatalog.dispositions.map(({ name }) => name), ...policy.delegation['require-human-approval']);
  const blockerEvents = blockerNames.map(name => live.timelineItems.nodes.findLast(e => e?.label?.name.toLowerCase() === name)?.id);
  return {
    ids,
    automatic,
    implementing: live.closedByPullRequestsReferences?.nodes.length > 0,
    approver: approval.actor.login,
    hash: digest(issue, branch, approval.id, ids, blockerEvents, classification(issue),
      policy.hash, automatic ? `policy:${issue.user.login}` : `human:${approval.actor.login}`),
    waiting
  };
}

async function currentIssue({ github, context, number }) {
  const { issue, label } = context.payload;
  const labeled = context.payload.action === 'labeled';
  if (labeled && (label.name.toLowerCase() !== READY || number !== issue.number)) return;
  if (!labeled && context.payload.action !== 'closed' && context.eventName !== 'workflow_dispatch') return;
  const { data: live } = await github.rest.issues.get({ ...context.repo, issue_number: number });
  if (live.pull_request || live.state !== 'open' || !isReady(live)) return;
  if (labeled && digest(live, classification(live)) !== digest(issue, classification(issue))) {
    throw new Error(`Issue changed after labeling. Review and reapply ${READY}.`);
  }
  const unresolved = blockers(live);
  if (unresolved.length) throw new Error(`Resolve ${unresolved.join(', ')} and reapply ${READY}.`);
  return live;
}

async function approve({ github, context, core, number = context.payload.issue.number, attempt = 1 }) {
  const { sender, action } = context.payload;
  const issue = await currentIssue({ github, context, number });
  if (!issue) return core.notice('No open issue with an active approval.');
  const { error } = implementation(issue);
  if (error) throw new Error(`${error} Then reapply ${READY}.`);
  const { hash, approver, waiting, automatic, implementing } = await eligibility({ github, context, issue });
  if (action === 'labeled' && (automatic || sender.type !== 'User' || sender.login !== approver)) {
    throw new Error(`Label author changed. Review and reapply ${READY}.`);
  }
  if (automatic) {
    if (policy.factory.autonomy === 'assisted' || !await trustedAuthor({ github, context, issue })) {
      throw new Error('Automatic authorization no longer valid. Request maintainer approval.');
    }
  } else {
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: approver });
    if (!['admin', 'maintain', 'write'].includes(data.permission)) {
      throw new Error(`Applying ${READY} requires repository write access. Have a maintainer reapply it.`);
    }
  }
  const stage = waiting.length ? 'Waiting for prerequisites' : hasAgent(issue) ? 'Copilot already assigned' :
    implementing ? 'Linked implementation exists' : 'Assigning Copilot';
  const next = waiting.length ? `Waiting for closing PRs to merge into the default branch: ${waiting.join(', ')}. ForgeFlow rechecks on completion.` :
    'Watch for the implementation PR. Approve Actions runs if GitHub asks.';
  const record = await delivery.approval({ github, context, issue });
  if (!record?.body.startsWith(`<!-- forgeflow:approved:${hash} -->`)) {
    if (automatic || action !== 'labeled' || attempt !== 1) {
      throw new Error(`Approval missing or changed. Review and reapply ${READY}.`);
    }
    await github.rest.issues.createComment({
      ...context.repo, issue_number: issue.number,
      body: delivery.render(`<!-- forgeflow:approved:${hash} -->\n**Implementation approved** by @${approver}. Policy \`${policy.hash.slice(0, 12)}\`. Changes to the issue, dependencies or policy require renewed approval.`, stage, next)
    });
  } else if (!hasAgent(issue)) {
    const botDispatch = automatic && context.actor === 'github-actions[bot]';
    const newAuthorization = botDispatch && record.body.includes(delivery.authorizedMarker);
    if ((action === 'closed' || botDispatch) && !newAuthorization && !record.body.includes(delivery.waitingMarker)) {
      return core.notice('No new authorization or recorded dependency wait to resume.');
    }
    await delivery.update({ github, context, issue, hash, core }, stage, next);
  }
  if (waiting.length) return core.notice(`Waiting on delivery of ${waiting.join(', ')}.`);
  if (hasAgent(issue)) return core.notice('Copilot is already assigned. Recheck the linked PR after any change to approval.');
  if (implementing) return core.notice('A closing PR already exists. Not starting a second implementation.');
  core.setOutput('hash', hash);
  core.setOutput('assign', 'true');
}

async function assign({ github, context, core, number = context.payload.issue.number, hash }) {
  const issue = await currentIssue({ github, context, number });
  if (!issue || hasAgent(issue)) return core.notice('Assignment no longer needed.');
  const live = await eligibility({ github, context, issue });
  if (live.hash !== hash || live.waiting.length || await approvalFor({ github, context, issue }) !== hash) {
    throw new Error(`Approval or dependency state changed before assignment. Review and reapply ${READY}.`);
  }
  if (live.implementing) return core.notice('A closing PR already exists.');
  if (live.automatic && (issue.assignees.length || !await trustedAuthor({ github, context, issue }))) {
    throw new Error('Ownership changed before automatic assignment. Request maintainer approval.');
  }
  const { owner, repo } = context.repo;
  const { data } = await github.request('POST /repos/{owner}/{repo}/issues/{issue_number}/assignees', {
    owner, repo, issue_number: issue.number,
    assignees: [COPILOT],
    agent_assignment: {
      target_repo: `${owner}/${repo}`,
      base_branch: context.payload.repository.default_branch,
      custom_instructions: require('./conventions.cjs').instructions(issue.number)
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
        await delivery.update(args, 'Approval expired', `Review the changed issue, policy and dependencies, then reapply ${READY}.`);
      } else if (!waiting.length) {
        await github.rest.actions.createWorkflowDispatch({
          ...context.repo, workflow_id: 'issue-intake.yml', ref: context.payload.repository.default_branch,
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
    await delivery.update({ ...args, hash }, 'Approval expired', `Resolve blockers, review the issue, reapply ${READY} and recheck the PR.`);
  }
}

module.exports = { approve, assign, approvalFor, blockers, classification, criteria, implementation, digest, eligibility, isAgent, isAgentPR, isReady, resumeWaiting, issueChanged, relationships, trustedAuthor, dependencyIds };
