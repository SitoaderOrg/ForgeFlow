// The Actions job reports whether upload worked. The GitHub Code Scanning
// app publishes the separate comparison verdict and PR-specific annotations.
async function codeScanningResult({ github, context, prNumber, sha, since, sleep }) {
  const started = Date.parse(since);
  if (!Number.isFinite(started)) throw new Error('Missing start time for Code Scanning.');
  for (let attempt = 0; attempt < 12; attempt++) {
    if (attempt) await sleep(5000);
    const { data } = await github.rest.checks.listForRef({
      ...context.repo, ref: sha, check_name: 'CodeQL', app_id: 57789, filter: 'latest', per_page: 100
    });
    if (data.total_count > data.check_runs.length) throw new Error('Incomplete CodeQL check list.');
    const checks = data.check_runs.filter(check =>
      check.name === 'CodeQL' && check.app?.slug === 'github-advanced-security' && check.app.id === 57789 &&
      check.head_sha === sha && check.pull_requests?.some(pr => pr.number === prNumber));
    if (checks.length > 1) throw new Error('Ambiguous CodeQL results for this PR.');
    const check = checks[0];
    if (check?.status !== 'completed' || !(Date.parse(check.completed_at) >= started)) continue;
    if (check.conclusion === 'success') return { result: 'success' };
    if (check.conclusion !== 'failure') throw new Error(`CodeQL verdict unavailable: ${check.conclusion}.`);
    const annotations = await github.paginate(github.rest.checks.listAnnotations, {
      ...context.repo, check_run_id: check.id, per_page: 100
    });
    const findings = annotations.filter(a => a.annotation_level === 'failure' &&
      /^apps\/[^/]+\//.test(a.path) && a.start_line && a.message)
      .map(a => `${a.path}:${a.start_line}: ${a.message}`).join('\n');
    return { result: 'failure', findings };
  }
  throw new Error('No fresh CodeQL results check for this PR head. Inspect Code Scanning and retry.');
}

module.exports = { codeScanningResult };
