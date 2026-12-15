const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv');
const { parseDocument } = require('yaml');

const ajv = new Ajv({ allErrors: true, ownProperties: true });
const policyPath = 'factory/FACTORY.md';
const validate = ajv.compile(require('../../factory/factory.schema.json'));
// Older v1 policies predate the explicit list. Keep their original approval hash.
const nonImplementationTypes = policy => policy.contracts.issues['non-implementation'] ?? ['investigation', 'question'];
const classifications = policy => [...Object.keys(policy.contracts.issues.types), ...nonImplementationTypes(policy)];
const protectedAreas = ['authentication', 'authorization', 'payments', 'infrastructure',
  'database-migrations', 'customer-data', 'security', 'factory'];

function parseFactory(text) {
  const source = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!source) throw new Error('FACTORY.md requires YAML frontmatter.');
  const doc = parseDocument(source[1], { stringKeys: true });
  const problem = doc.errors[0] || doc.warnings[0];
  if (problem) throw new Error(`Invalid FACTORY.md: ${problem.message}`);
  const policy = doc.toJS({ maxAliasCount: 0 });
  if (!validate(policy)) throw new Error(`Invalid FACTORY.md: ${ajv.errorsText(validate.errors)}`);
  const labels = Object.values(policy.labels);
  const reserved = [...classifications(policy), 'duplicate', 'invalid', 'wontfix', 'help wanted', 'good first issue',
    'agentic-workflows', 'dependencies', 'javascript', 'accessibility', 'human-review-needed',
    'remediation-blocked', 'remediation-superseded', 'review-completed', ...policy.delegation['require-human-approval']];
  if (new Set(labels).size !== labels.length || labels.some(l => reserved.includes(l) ||
    /-(passed|failed|remediation|alert|required)$/.test(l) || l === 'needs-metadata')) {
    throw new Error('FACTORY.md lifecycle labels must be distinct from each other and classification or gate labels.');
  }
  if (protectedAreas.some(area => !policy.delegation['require-human-approval'].includes(area))) {
    throw new Error('FACTORY.md cannot remove mandatory human-review areas.');
  }
  const branches = policy.conventions.branches;
  if (branches['agent-prefixes'].some(prefix => branches['allowed-prefixes'].includes(prefix))) {
    throw new Error('FACTORY.md agent branch prefixes must be separate from ordinary prefixes.');
  }
  const limits = policy.reviewability;
  if (!(limits['preferred-lines'] < limits['justification-above'] &&
        limits['justification-above'] < limits['approval-above'])) {
    throw new Error('FACTORY.md reviewability limits must increase from preferred to justification to approval.');
  }
  // Ignore prose, comments and map ordering when comparing policy revisions.
  const canonical = JSON.stringify(policy, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return { ...policy, hash: createHash('sha256').update(canonical).digest('hex') };
}

const policy = parseFactory(readFileSync(path.resolve(__dirname, '../..', policyPath), 'utf8'));

if (require.main === module) {
  console.log(`${policy.factory.name}: ${policy.factory.autonomy} (policy v${policy.version}, ${policy.hash.slice(0, 12)})`);
}

module.exports = { policy, policyPath, parseFactory, types: classifications(policy), nonImplementation: nonImplementationTypes(policy) };
