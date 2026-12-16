const { policy, types, nonImplementation, labelCatalog } = require('./factory.cjs');
const contract = require('./contract.cjs');
const delivery = require('./delivery.cjs');
const { sections } = require('./sections.cjs');
const { labels, intake } = policy;
const marker = '<!-- forgeflow:triage -->';
const dispositions = labelCatalog.dispositions.map(({ name }) => name);
const stopLabels = [...dispositions, ...nonImplementation];
const fingerprint = (issue, ids) => contract.digest(issue, issue.updated_at, ids, policy.hash);
const has = (issue, label) => issue.labels.some(l => l.name.toLowerCase() === label);

async function triageComment({ github, context, issue }) {
  const params = { ...context.repo, issue_number: issue.number };
  const comments = await github.paginate(github.rest.issues.listComments, { ...params, per_page: 100 });
  const previous = comments.findLast(c => c.user?.login === 'github-actions[bot]' && c.body.startsWith(marker));
  async function write(message) {
    const body = `${marker}\n### Issue triage\n\n${message}\n\nPolicy: ${policy.factory.autonomy} \`${policy.hash.slice(0, 12)}\`.`;
    if (!previous) await github.rest.issues.createComment({ ...params, body });
    else if (previous.body !== body) await github.rest.issues.updateComment({ ...context.repo, comment_id: previous.id, body });
  }
  return { comments, previous, write };
}

// Only the event router can request triage. Neither replies nor dispatch inputs
// can substitute for an author's actual issue body.
async function route({ github, context, core }) {
  const { issue, action, changes, sender, label } = context.payload;
  if (issue.pull_request) return [];
  const changedLabel = label?.name.toLowerCase();
  if (action === 'labeled' && changedLabel === labels.authorized && sender.type === 'User' && issue.state === 'open') {
    return [issue.number];
  }
  if ((action === 'unlabeled' && changedLabel === labels.authorized) ||
      (contract.isReady(issue) && (action === 'closed' || action === 'edited' ||
        (['labeled', 'unlabeled'].includes(action) && types.includes(changedLabel)) ||
        (action === 'labeled' && contract.blockers(issue).includes(changedLabel))))) {
    await contract.issueChanged({ github, context, core });
  }
  if (!intake['auto-triage'] || issue.state !== 'open' || contract.isReady(issue) || sender?.type !== 'User') return [];
  const reply = context.eventName === 'issue_comment' && intake['conversational-clarification'] &&
    has(issue, labels.clarification) && sender.login === issue.user.login;
  if (action !== 'opened' && !(action === 'edited' && (changes?.body || changes?.title)) && !reply) return [];
  let { data: current } = await github.rest.issues.get({ ...context.repo, issue_number: issue.number });
  if (current.state !== 'open' || contract.isReady(current) || contract.digest(current) !== contract.digest(issue)) return [];
  const graph = await contract.relationships({ github, context, issue: current });
  if (graph.subIssuesSummary.total || graph.closedByPullRequestsReferences.nodes.length || current.assignees.length) return [];
  const disposition = dispositions.find(name => has(current, name));
  if (disposition) {
    const { write } = await triageComment({ github, context, issue: current });
    await write(`**No new implementation**\n\n**Why:** The issue is marked \`${disposition}\`.\n\n**Next:** Follow the existing disposition; ForgeFlow will not start a new assignment.`);
    return [];
  }
  // The engineering form asks for a Kind instead of carrying a static type label.
  const kind = sections(current.body, { issue: true }).field('Kind').toLowerCase();
  if (!contract.classification(current).length && Object.hasOwn(policy.contracts.issues.types, kind)) {
    await github.rest.issues.addLabels({ ...context.repo, issue_number: current.number, labels: [kind] });
    ({ data: current } = await github.rest.issues.get({ ...context.repo, issue_number: issue.number }));
  }
  // Unknown types need classification; replies can ask for help with incomplete drafts.
  const [type, conflict] = contract.classification(current);
  if (!reply && !conflict && Object.hasOwn(policy.contracts.issues.types, type) &&
      !nonImplementation.some(name => has(current, name)) &&
      !contract.blockers(current).some(name => name !== labels.clarification)) {
    const { error } = contract.implementation(current);
    if (error) {
      const { write } = await triageComment({ github, context, issue: current });
      if (!has(current, labels.clarification)) {
        await github.rest.issues.addLabels({ ...context.repo, issue_number: current.number, labels: [labels.clarification] });
      }
      await write(`**Waiting for the issue author** · Work type: \`${type}\`\n\n**Why:** ${error}\n\n**Next:** Author: edit the issue body. ForgeFlow will reassess it after the edit.`);
      return [];
    }
  }
  await github.rest.actions.createWorkflowDispatch({
    ...context.repo, workflow_id: 'issue-triage.lock.yml', ref: context.payload.repository.default_branch,
    inputs: {
      issue_number: String(issue.number), snapshot: fingerprint(current, contract.dependencyIds(graph)),
      protected_areas: JSON.stringify(policy.delegation['require-human-approval']),
      author_edit: !reply && sender.type === 'User' && sender.login === current.user.login ? 'true' : 'false'
    }
  });
  return [];
}

function parseReport(result) {
  const envelope = JSON.parse(result);
  const item = envelope?.items?.[0];
  if (envelope?.errors?.length || !Array.isArray(envelope?.items) || envelope.items.length !== 1 || item?.type !== 'noop') {
    throw new Error('Expected one staged triage result.');
  }
  const report = JSON.parse(item.message);
  const enums = {
    type: [...types, 'other'], complexity: ['small', 'medium', 'large', 'unknown'],
    risk: ['low', 'medium', 'high', 'unknown'], priority: ['P1', 'P2', 'P3'],
    severity: ['SEV1', 'SEV2', 'SEV3', 'SEV4', 'unknown', 'n/a'],
    readiness: ['ready', 'clarification', 'planning', 'approval', 'duplicate', 'non-implementation'],
    confidence: ['high', 'medium', 'low']
  };
  if (!report || Object.entries(enums).some(([k, allowed]) => !allowed.includes(report[k])) ||
      (report.type === 'bug') === (report.severity === 'n/a') ||
      typeof report.app !== 'string' || !/^[a-zA-Z0-9_-]{0,100}$/.test(report.app) ||
      !Array.isArray(report.areas) || !report.areas.length || report.areas.length > 12 ||
      report.areas.some(a => typeof a !== 'string' || !/^[a-z][a-z0-9:_-]{0,49}$/.test(a)) ||
      typeof report.summary !== 'string' || !report.summary.trim() || report.summary.length > 1200 ||
      typeof report.duplicate !== 'boolean' || typeof report.complete !== 'boolean') {
    throw new Error('Invalid triage assessment. No work authorized.');
  }
  return report;
}

const outcome = (next, ...reasons) => ({ next, reasons: reasons.filter(Boolean) });
const list = names => names.map(name => `\`${name}\``).join(', ');
const appNames = text => new Set(Array.from(text.matchAll(/\bapps\/([\w.-]+)/g), m => m[1].replace(/\.$/, '')));

function decision(issue, report, config = policy) {
  const { factory, delegation } = config;
  const stopped = stopLabels.filter(name => has(issue, name));
  if (report.duplicate || report.readiness === 'duplicate') return outcome('stop', 'Triage identified a duplicate.');
  if (report.readiness === 'non-implementation' || report.type === 'other' || nonImplementation.includes(report.type)) {
    return outcome('stop', 'Triage did not identify work for an implementation agent.');
  }
  if (stopped.length) return outcome('stop', `Issue labels exclude implementation: ${list(stopped)}.`);
  if (report.readiness === 'planning' || report.complexity === 'large') return outcome('planning',
    report.readiness === 'planning' && 'Triage identified a planning decision.',
    report.complexity === 'large' && 'The change is too large for one reviewable PR.');
  const classified = contract.classification(issue);
  if (classified.some(type => type !== report.type)) {
    return outcome('approval', `The existing work type (${list(classified)}) conflicts with triage's assessment (\`${report.type}\`).`);
  }
  const { error } = contract.implementation(issue, report.type, config.contracts.issues);
  if (error || report.readiness === 'clarification' || (!report.complete && report.readiness !== 'approval')) {
    return outcome('clarification', error || 'Triage needs more information in the issue body before implementation.');
  }
  const content = `${issue.title}\n${issue.body}`;
  const visible = sections(issue.body, { issue: true });
  const appInContract = appNames(`${issue.title}\n${visible.text}`).has(report.app);
  const text = content.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const protectedAreas = delegation['require-human-approval'].filter(area => report.areas.includes(area) || has(issue, area) ||
    `-${text}-`.includes(`-${area}-`));
  const sensitive = /(^|-)(github-workflows|github-scripts|auth|access-controls?|login|passwords?|sign-in|payment|billing|permissions?|migrations?|secrets?)(-|$)/.exec(text);
  const approval = outcome('approval',
    report.readiness !== 'ready' && 'Triage explicitly requested maintainer review.',
    factory.autonomy === 'assisted' && 'Assisted mode requires maintainer authorization.',
    !config.intake['auto-classify'] && !has(issue, report.type) && `Automatic classification is off and the \`${report.type}\` label is missing.`,
    report.confidence !== 'high' && `Triage confidence was ${report.confidence}; automatic authorization requires high confidence.`,
    !report.app && 'Triage could not identify one target app.',
    report.priority === 'P1' && 'Priority is P1; urgent incidents require a maintainer.',
    ['SEV1', 'SEV2'].includes(report.severity) && `Bug severity is ${report.severity}, which requires a maintainer.`,
    !delegation.types.includes(report.type) && `Policy does not delegate the \`${report.type}\` work type.`,
    !delegation.risk.includes(report.risk) && `Policy does not delegate ${report.risk} risk.`,
    !delegation.complexity.includes(report.complexity) && `Policy does not delegate ${report.complexity} complexity.`,
    factory.autonomy === 'selective' && (report.complexity !== 'small' || report.risk !== 'low') && 'Selective mode delegates only small, low-risk work.',
    protectedAreas.length && `Protected areas require human review: ${list(protectedAreas)}.`,
    sensitive && `The issue mentions a protected topic: \`${sensitive[2]}\`.`,
    (appNames(content).size !== 1 || !appInContract) && 'The visible contract must name exactly one `apps/<app>` path matching the assessment.');
  return approval.reasons.length ? approval : outcome('automatic');
}

async function publish({ github, context, core, result }) {
  const { inputs, repository } = context.payload;
  const number = Number(inputs.issue_number);
  if (context.eventName !== 'workflow_dispatch' || context.actor !== 'github-actions[bot]' ||
      context.ref !== `refs/heads/${repository.default_branch}` || !intake['auto-triage'] ||
      !Number.isSafeInteger(number) || number < 1) throw new Error('Untrusted triage dispatch.');
  const report = parseReport(result);
  const params = { ...context.repo, issue_number: number };
  const { data: issue } = await github.rest.issues.get(params);
  if (issue.pull_request || issue.state !== 'open' || contract.isReady(issue)) return core.notice('Issue no longer needs triage.');
  const args = { github, context, core, issue };
  const graph = await contract.relationships(args);
  if (fingerprint(issue, contract.dependencyIds(graph)) !== inputs.snapshot) {
    return core.notice('Issue, dependencies or policy changed during triage. Ignoring stale result.');
  }
  const events = graph.timelineItems.nodes;
  const last = name => events.findLast(e => e?.label?.name.toLowerCase() === name);
  const { comments, previous, write } = await triageComment(args);
  let resultDecision = decision(issue, report);
  const existing = outcome('stop',
    graph.subIssuesSummary.total && 'This issue tracks sub-issues; implementation belongs on the children.',
    graph.closedByPullRequestsReferences.nodes.length && 'An implementation PR already references this issue.',
    issue.assignees.length && 'The issue is already assigned.');
  if (existing.reasons.length) resultDecision = existing;
  if (resultDecision.next === 'automatic' && inputs.author_edit !== 'true' && has(issue, labels.clarification)) {
    resultDecision = outcome('clarification', 'A reply does not update the implementation contract. Put the agreed details in the issue body.');
  }
  if (resultDecision.next === 'automatic') {
    const hold = outcome('approval',
      inputs.author_edit !== 'true' && 'This assessment was not triggered by the author opening or editing the issue.',
      last(labels.authorized) && 'There is a previous authorization label event; only a maintainer may renew authorization.',
      graph.editor && graph.editor.login !== issue.user.login && 'Someone other than the issue author edited the contract.',
      (graph.blockedBy.nodes.length !== graph.issueDependenciesSummary.totalBlockedBy ||
        graph.blockedBy.nodes.some(d => !d?.id || d.repository.nameWithOwner !== `${context.repo.owner}/${context.repo.repo}`)) &&
        'Not all blocking dependencies could be verified in this repository. Resolve external or inaccessible prerequisites first.',
      comments.some(c => c.user?.login === 'github-actions[bot]' && c.body.startsWith('<!-- forgeflow:approved:')) &&
        'A previous approval exists; a maintainer must authorize the current contract.');
    if (hold.reasons.length) resultDecision = hold;
    else if (!await contract.trustedAuthor(args)) resultDecision = outcome('approval', 'The issue author does not qualify for automatic delegation under the trusted-author policy.');
    else {
      const { data: apps } = await github.rest.repos.getContent({
        ...context.repo, ref: repository.default_branch, path: 'apps'
      });
      if (!Array.isArray(apps) || !apps.some(a => a.type === 'dir' && a.name === report.app)) {
        resultDecision = outcome('approval', `Could not verify \`apps/${report.app}\` on the default branch.`);
      }
    }
  }

  // Clear only a blocker this publisher previously placed, never a maintainer decision.
  const remaining = new Set(contract.blockers(issue));
  for (const name of remaining) {
    const actor = last(name)?.actor;
    if (name !== labels[resultDecision.next] && name !== labels.approval && previous &&
        actor?.__typename === 'Bot' && /^github-actions(\[bot\])?$/.test(actor.login)) {
      await github.rest.issues.removeLabel({ ...params, name });
      remaining.delete(name);
    } else if (resultDecision.next === 'automatic') {
      resultDecision = outcome('approval', `The existing \`${name}\` hold cannot be cleared automatically.`);
    }
  }
  const { next, reasons } = resultDecision;
  const add = [];
  const classified = contract.classification(issue);
  if (intake['auto-classify'] && report.confidence === 'high' && types.includes(report.type) && !classified.length) {
    add.push(report.type);
    classified.push(report.type);
  }
  if (report.areas.includes('ui') && !has(issue, 'ui')) add.push('ui');
  if (labels[next] && !has(issue, labels[next])) add.push(labels[next]);
  if (add.length) await github.rest.issues.addLabels({ ...params, labels: add });
  const summary = report.summary.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\r\n@`]/g, ' ').replace(/([[\]()!*_\\])/g, '\\$1');
  const heading = { stop: 'No new implementation', planning: 'Planning needed', clarification: 'Waiting for the issue author',
    approval: 'Waiting for a maintainer — Copilot has not been assigned', automatic: 'Eligible for automatic authorization' }[next];
  const guidance = {
    stop: 'Follow the existing work or disposition; ForgeFlow will not start a new assignment.',
    clarification: 'Author: edit the issue body with the missing details. ForgeFlow will reassess the edit.',
    planning: 'Author and maintainer: resolve the design or split the work, then update the issue for reassessment.',
    automatic: 'No action needed now. ForgeFlow will check prerequisites before assignment.'
  };
  let author = '';
  if (next === 'approval') {
    remaining.add(labels.approval);
    const correctType = classified.length === 1 && classified[0] === report.type;
    if (correctType && report.complete && report.readiness === 'ready' && remaining.size === 1) {
      author = '\n\n**Issue author:** No edit is needed solely to grant approval.';
    }
    const typeAction = correctType ? `keep \`${report.type}\`` : 'choose exactly one implementation label that matches the work';
    guidance.approval = `Maintainer: review the reasons above. If the concerns are resolved and you approve this work, ${typeAction}, remove ${list([...remaining])}, ` +
      `then apply \`${labels.authorized}\`. ForgeFlow will check prerequisites before assigning Copilot.`;
  }
  const why = reasons.length ? `\n\n**Why:**\n${reasons.map(r => `- ${r}`).join('\n')}` : '';
  await write(`**${heading}**\n\n**Assessed work type:** \`${report.type}\`${why}${author}\n\n**Next:** ${guidance[next]}\n\n` +
    `**Assessment:** ${summary}\n\nPriority: ${report.priority} · Severity: ${report.severity} · Areas: ${list(report.areas)} · Complexity: ${report.complexity} · Risk: ${report.risk}`);
  if (next !== 'automatic') return;

  const { data: current } = await github.rest.issues.get(params);
  if (current.state !== 'open' || contract.digest(current) !== contract.digest(issue) || current.assignees.length ||
      contract.blockers(current).length || contract.isReady(current) || !has(current, report.type) ||
      decision(current, report).next !== 'automatic') {
    throw new Error('Issue changed before authorization. Review manually.');
  }
  await github.rest.issues.addLabels({ ...params, labels: [labels.authorized] });
  const live = await contract.eligibility({ ...args, issue: current });
  if (!live.automatic || live.implementing || fingerprint(issue, live.ids) !== inputs.snapshot) {
    throw new Error('Could not verify the policy label event or prerequisites. Review manually.');
  }
  const header = `<!-- forgeflow:approved:${live.hash} -->\n**Authorized by policy** v${policy.version} \`${policy.hash}\` (${policy.factory.autonomy}, ${report.type}, ${report.complexity}, ${report.risk} risk).`;
  await github.rest.issues.createComment({ ...params, body: delivery.render(header, 'Authorized', 'Checking prerequisites before assignment.') });
  await github.rest.actions.createWorkflowDispatch({
    ...context.repo, workflow_id: 'issue-intake.yml', ref: repository.default_branch,
    inputs: { issue_number: String(number) }
  });
}

module.exports = { route, publish, decision, parseReport };
