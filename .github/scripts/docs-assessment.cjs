function affectedApps(files) {
  const apps = new Set();
  for (const { filename, previous_filename } of files) {
    for (const path of [filename, previous_filename]) {
      const app = /^apps\/([^/]+)\//.exec(path || '')?.[1];
      if (app) apps.add(app);
    }
  }
  return [...apps].sort();
}

// Only these validator-authored messages may be published on the PR, never raw report text.
class DocsEvidenceError extends Error {}

function parseEvidence(raw, { head, base, apps }) {
  const envelope = JSON.parse(raw);
  const item = envelope?.items?.[0];
  if (envelope?.errors?.length || !Array.isArray(envelope?.items) || envelope.items.length !== 1 || item?.type !== 'noop') {
    throw new DocsEvidenceError('Expected exactly one screened documentation assessment.');
  }
  const report = JSON.parse(item.message);
  if (report?.head !== head || report.base !== base || !Array.isArray(report.apps)) {
    throw new DocsEvidenceError('Documentation evidence is missing or belongs to a different revision.');
  }
  const missing = new Set(apps);
  for (const row of report.apps) {
    if (!row || !missing.delete(row.app) || !['accurate', 'not-needed', 'drift', 'unverified'].includes(row.outcome) ||
        typeof row.evidence !== 'string' || !row.evidence.trim()) {
      throw new DocsEvidenceError('Invalid, duplicate or unexpected documentation evidence.');
    }
    if (row.evidence.length > 500) {
      throw new DocsEvidenceError(`Docs report rejected: evidence is ${row.evidence.length} characters (maximum 500).`);
    }
    if (row.outcome === 'accurate' && (typeof row.guide !== 'string' ||
        !row.guide.startsWith(`apps/${row.app}/`) || !/\.(md|mdx|rst|adoc)$/i.test(row.guide) ||
        /[\\\p{Cc}]/u.test(row.guide) || row.guide.split('/').some(s => !s || s === '.' || s === '..'))) {
      throw new DocsEvidenceError('An accurate verdict must cite a guide in the affected app.');
    }
  }
  if (missing.size) throw new DocsEvidenceError('Documentation evidence does not cover every affected app.');
  return report.apps;
}

module.exports = { affectedApps, parseEvidence, DocsEvidenceError };
