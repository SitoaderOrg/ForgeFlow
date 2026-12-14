// Keep the immutable approval line and replace only the progress below it.
const marker = '<!-- forgeflow:delivery -->';
const approved = /^<!-- forgeflow:approved:([a-f0-9]{64}) -->/;
const waitingMarker = '<!-- forgeflow:waiting-for-dependencies -->';
const authorizedMarker = '<!-- forgeflow:pending-assignment -->';

async function approval({ github, context, issue }) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo, issue_number: issue.number, per_page: 100
  });
  return comments.findLast(c => c.user?.login === 'github-actions[bot]' && approved.test(c.body));
}

async function approvalFor(args) {
  return approved.exec((await approval(args))?.body)?.[1];
}

function render(header, stage, next, pr) {
  const link = pr ? ` | PR #${pr.number} at \`${pr.head.sha.slice(0, 7)}\`` : '';
  const waiting = stage === 'Waiting for prerequisites' ? `\n${waitingMarker}` : stage === 'Authorized' ? `\n${authorizedMarker}` : '';
  return `${header.trimEnd()}\n\n${marker}${waiting}\n### ForgeFlow delivery${link}\n\n**${stage}**\n\n**Next:** ${next}`;
}

async function update({ github, context, issue, hash, pr, core, assigning }, stage, next) {
  try {
    const comment = await approval({ github, context, issue });
    if (!comment || (hash && !comment.body.startsWith(`<!-- forgeflow:approved:${hash} -->`))) return;
    if (assigning && !comment.body.includes('**Assigning Copilot**')) return;
    const body = render(comment.body.split(marker)[0], stage, next, pr);
    if (body !== comment.body) {
      await github.rest.issues.updateComment({ ...context.repo, comment_id: comment.id, body });
    }
  } catch (error) {
    // A notification failure must never repeat an assignment or change a verdict.
    core.warning(`Cannot update delivery status on #${issue.number}: ${error.message}`);
  }
}

async function links({ github, context, pr }) {
  const { repository } = await github.graphql(`query($owner:String!, $repo:String!, $number:Int!) {
    repository(owner:$owner, name:$repo) {
      pullRequest(number:$number) {
        closingIssuesReferences(first: 10) {
          pageInfo { hasNextPage }
          nodes { number repository { nameWithOwner } }
        }
      }
    }
  }`, { ...context.repo, number: pr.number });
  const refs = repository.pullRequest.closingIssuesReferences;
  return {
    truncated: refs.pageInfo.hasNextPage,
    local: refs.nodes.filter(n => n.repository.nameWithOwner === `${context.repo.owner}/${context.repo.repo}`)
  };
}

async function engineering(args, state, summary) {
  const { pr, context, core } = args;
  if (pr.head.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}`) return;
  try {
    const { local, truncated } = await links(args);
    if (truncated || local.length !== 1) return;
    const next = state === 'failure' ? 'Author: address the failed checks on the PR, then push a correction.' :
      pr.draft ? 'Review the draft when Copilot finishes. Approve required Actions runs and mark it ready for review.' :
        state === 'success' ? 'Waiting for Copilot review and independent acceptance.' : 'Wait for engineering checks and any automated repairs.';
    await update({ ...args, issue: local[0] }, `Engineering: ${summary}`, next);
  } catch (error) {
    core.warning(`Cannot resolve issue for PR #${pr.number}: ${error.message}`);
  }
}

module.exports = { approval, approvalFor, render, update, links, engineering, waitingMarker, authorizedMarker };
