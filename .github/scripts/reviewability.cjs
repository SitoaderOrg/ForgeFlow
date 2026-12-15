const { sections } = require('./sections.cjs');
const generated = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|^\.github\/workflows\/[^/]+\.lock\.yml$/;
const tests = /(^|\/)(tests?|spec|__tests__)(\/|$)|\.(test|spec)\.|_test\.go$|\/test_[^/]+\.py$/i;

async function approved({ github, context, pr }, requiredLine) {
  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    ...context.repo, pull_number: pr.number, per_page: 100
  });
  const seen = new Set();
  for (const review of reviews.reverse()) {
    const user = review.user;
    if (review.commit_id !== pr.head.sha || user?.type !== 'User' || user.login === pr.user.login ||
        seen.has(user.login) || review.state === 'COMMENTED') continue;
    seen.add(user.login);
    if (review.state !== 'APPROVED' || (requiredLine && !requiredLine.test(review.body || ''))) continue;
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: user.login });
    if (['admin', 'maintain', 'write'].includes(data.permission)) return true;
  }
  return false;
}

async function checkPolicyChange({ github, context, pr, files }) {
  const paths = files.flatMap(f => [f.filename, f.previous_filename]).filter(Boolean);
  if (!paths.some(p => /^(FACTORY\.md|factory\/(FACTORY\.md|factory\.schema\.json)|\.github\/scripts\/factory\.(cjs|schema\.json))$/.test(p))) return;
  if (paths.some(p => p.startsWith('apps/'))) throw new Error('Submit factory policy separately from application changes.');
  if (paths.includes('FACTORY.md') || paths.includes('factory/FACTORY.md')) {
    // Let the trusted base validate the one-time move, not a second policy or an arbitrary rename.
    const file = paths.includes('factory/FACTORY.md')
      ? files.find(f => f.filename === 'factory/FACTORY.md' && f.status === 'renamed' && f.previous_filename === 'FACTORY.md')
      : files.find(f => f.filename === 'FACTORY.md');
    if (!file || file.status === 'removed') throw new Error('FACTORY.md cannot be removed or renamed.');
    // Fetch the candidate as data; never load its validator, package scripts or dependencies.
    const { data } = await github.rest.git.getBlob({ ...context.repo, file_sha: file.sha });
    if (data.encoding !== 'base64') throw new Error('Cannot verify proposed FACTORY.md.');
    require('./factory.cjs').parseFactory(Buffer.from(data.content, 'base64').toString('utf8'));
  }
  if (!await approved({ github, context, pr })) {
    throw new Error('Factory changes need an independent write-level human approval on this SHA. Re-run the scope check after review.');
  }
}

async function assess({ github, context, pr, limits = require('./factory.cjs').policy.reviewability }) {
  const files = await github.paginate(github.rest.pulls.listFiles, {
    ...context.repo, pull_number: pr.number, per_page: 100
  });
  if (files.length !== pr.changed_files) throw new Error('Incomplete PR file list; split the PR or retry on the current head.');
  await checkPolicyChange({ github, context, pr, files });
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
  const { 'preferred-lines': small, 'justification-above': justify, 'approval-above': approve } = limits;
  const size = total <= small ? 'Small' : total <= justify ? 'Medium' : total <= approve ? 'Large' : 'Excessive';
  const details = `${size}: ${total} handwritten lines (${counts.code} code, ${counts.tests} tests, ${counts.docs} docs), ${counts.generated} generated; ${files.length} files, ${apps.size} apps.`;
  const { policy } = require('./factory.cjs');
  const { field, text } = sections(pr.body);
  const guide = field('Review guide');
  const brief = files.length === 1 && total <= small && !files[0].previous_filename &&
    /^apps\/[^/]+\/(?:README|docs\/.+)\.(md|rst|adoc)$/i.test(files[0].filename);
  const missingGuide = policy.conventions['pull-requests']['require-review-guide'] &&
    !brief && (guide.length < 20 || !files.some(f => guide.includes(f.filename)));
  const description = [];
  for (const name of policy.contracts['pull-requests'].required) {
    if (field(name).length < (name === 'Summary' ? 20 : 1)) {
      description.push(name === 'Summary' ? 'Explain what changed and why under ## Summary (20+ characters).' :
        'Include ## Verification with checks and results, or state what was not verified and why.');
    }
  }
  if (/todo|fill this out/i.test(text)) description.push('Replace placeholder text.');
  if (missingGuide) description.push('Include a ## Review guide (20+ characters) naming a changed repository-relative path, risk and manual check.');
  const errors = [];
  if (total > justify && field('Size justification').length < 20) {
    errors.push('Split the PR or explain why it must ship together under ## Size justification (20+ characters).');
  }
  if (total > approve && !await approved({ github, context, pr }, /^ForgeFlow: allow large PR[ \t]*$/im)) {
    errors.push('Split the PR or obtain a write-level human approval on this SHA with the line "ForgeFlow: allow large PR", then force a pipeline recheck.');
  }
  return { details, missingGuide, description, errors };
}

module.exports = { assess, checkPolicyChange };
