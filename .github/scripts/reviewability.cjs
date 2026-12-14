const generated = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|^\.github\/workflows\/[^/]+\.lock\.yml$/;
const tests = /(^|\/)(tests?|spec|__tests__)(\/|$)|\.(test|spec)\.|_test\.go$|\/test_[^/]+\.py$/i;

function section(body, heading) {
  const parts = body.replace(/<!--[\s\S]*?-->/g, '').split(/^##[ \t]+(.+?)\s*$/gm);
  const index = parts.findIndex((part, i) => i % 2 && part.toLowerCase() === heading);
  return index < 0 ? '' : parts[index + 1].trim();
}

async function exception({ github, context, pr }) {
  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    ...context.repo, pull_number: pr.number, per_page: 100
  });
  const seen = new Set();
  for (const review of reviews.reverse()) {
    const user = review.user;
    if (review.commit_id !== pr.head.sha || user?.type !== 'User' || user.login === pr.user.login ||
        seen.has(user.login) || review.state === 'COMMENTED') continue;
    seen.add(user.login);
    if (review.state !== 'APPROVED' || !/^ForgeFlow: allow large PR[ \t]*$/im.test(review.body || '')) continue;
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: user.login });
    if (['admin', 'maintain', 'write'].includes(data.permission)) return true;
  }
  return false;
}

async function assess({ github, context, pr }) {
  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...context.repo, pull_number: pr.number, per_page: 100
  });
  if (files.length !== pr.changed_files) throw new Error('Incomplete PR file list; split the PR or retry on the current head.');
  const counts = { code: 0, tests: 0, docs: 0, generated: 0 };
  const apps = new Set();
  for (const { filename, additions, deletions } of files) {
    const app = /^apps\/([^/]+)\//.exec(filename);
    if (app) apps.add(app[1]);
    const kind = generated.test(filename) ? 'generated' : tests.test(filename) ? 'tests' :
      /\.(md|rst|adoc)$/i.test(filename) ? 'docs' : 'code';
    counts[kind] += additions + deletions;
  }
  const total = counts.code + counts.tests + counts.docs;
  const size = total <= 200 ? 'Small' : total <= 400 ? 'Medium' : total <= 800 ? 'Large' : 'Excessive';
  const details = `${size}: ${total} handwritten lines (${counts.code} code, ${counts.tests} tests, ${counts.docs} docs), ${counts.generated} generated; ${files.length} files, ${apps.size} apps.`;
  const guide = section(pr.body || '', 'review guide');
  const brief = files.length === 1 && total <= 200 && !files[0].previous_filename &&
    /^apps\/[^/]+\/(?:README|docs\/.+)\.(md|rst|adoc)$/i.test(files[0].filename);
  const missingGuide = !brief && (guide.length < 20 || !files.some(f => guide.includes(f.filename)));
  const errors = [];
  if (total > 400 && section(pr.body || '', 'size justification').length < 20) {
    errors.push('Split the PR or explain why it must ship together under ## Size justification (20+ characters).');
  }
  if (total > 800 && !await exception({ github, context, pr })) {
    errors.push('Split the PR or obtain a write-level human approval on this SHA with the line "ForgeFlow: allow large PR", then force a pipeline recheck.');
  }
  return { details, missingGuide, errors };
}

module.exports = { assess };
