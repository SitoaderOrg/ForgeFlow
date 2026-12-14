const { execFileSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');

const { policy, types, parseFactory } = require('./factory.cjs');
const labels = Object.values(policy.labels);
const required = ['pr-quality', 'gate/acceptance', 'gate/security'];

function assess({ workflows, deployed, actions, installedLabels, token, agent, rules, classic, deployedPolicy }) {
  const rows = [];
  function check(name, ok, remedy) {
    rows.push({ name, state: ok == null ? 'Unknown' : ok ? 'Ready' : 'Missing',
      next: ok == null ? 'Check access and verify in GitHub settings.' : ok ? '' : remedy });
  }
  const missing = workflows.filter(file => !deployed?.some(w => w.path === `.github/workflows/${file}` && w.state === 'active'));
  check('Actions enabled', actions?.enabled, 'Enable GitHub Actions.');
  check('Active workflows', deployed && !missing.length, `Publish or enable: ${missing.join(', ')}`);
  check('Matching default-branch policy', deployedPolicy && deployedPolicy.hash === policy.hash,
    'Review differences between local and default-branch FACTORY.md before activation.');
  const absent = labels.filter(name => !installedLabels?.includes(name));
  check('Lifecycle labels', installedLabels && !absent.length, `Create: ${absent.join(', ')}`);
  if (policy.intake['auto-classify']) {
    const missingTypes = types.filter(name => !installedLabels?.includes(name));
    check('Classification labels', installedLabels && !missingTypes.length, `Create: ${missingTypes.join(', ')}`);
  }
  check('Assignment secret name', token, 'Configure COPILOT_ASSIGNMENT_TOKEN; never paste its value into chat.');
  check('Copilot assignable for current user', agent, 'Enable Copilot cloud agent and check access.');
  for (const name of required) {
    const enforced = rules?.some(r => r.type === 'required_status_checks' &&
      r.parameters.required_status_checks.some(s => s.context === name)) ||
      classic?.required_status_checks?.contexts.includes(name);
    check(`Required: ${name}`, enforced || (rules && classic ? false : null), `Require ${name} from GitHub Actions.`);
  }
  const review = rules?.some(r => r.type === 'pull_request' && r.parameters.required_approving_review_count > 0) ||
    classic?.required_pull_request_reviews?.required_approving_review_count > 0;
  check('Human approval rule', review || (rules && classic ? false : null), 'Require at least one approving review.');
  return rows;
}

if (require.main === module) {
  const gh = (...args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const { nameWithOwner: repo, defaultBranchRef } = gh('repo', 'view', '--json', 'nameWithOwner,defaultBranchRef');
  const branch = encodeURIComponent(defaultBranchRef.name);
  const api = (route, ...args) => {
    try {
      return gh('api', `repos/${repo}/${route}`, ...args);
    } catch (error) {
      if (route.endsWith('/protection') && error.stderr?.includes('Branch not protected')) return {};
      console.error(`Could not inspect ${route}; verify permissions and connectivity.`);
      return null;
    }
  };
  let agent;
  try {
    const result = gh('api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=query($owner:String!, $repo:String!) {
      repository(owner:$owner, name:$repo) {
        suggestedActors(first:10, query:"copilot", capabilities:[CAN_BE_ASSIGNED]) { nodes { login } }
      }
    }`);
    agent = result.data.repository.suggestedActors.nodes.some(a => /^copilot-swe-agent(\[bot\])?$/i.test(a.login));
  } catch {
    console.error('Could not inspect Copilot assignment eligibility.');
  }
  const definition = api(`contents/FACTORY.md?ref=${branch}`);
  const deployedPolicy = definition && parseFactory(Buffer.from(definition.content, 'base64').toString('utf8'));
  const rows = assess({
    deployedPolicy,
    workflows: readdirSync(path.join(__dirname, '..', 'workflows')).filter(f => f.endsWith('.yml')),
    actions: api('actions/permissions'),
    deployed: api('actions/workflows?per_page=100', '--paginate', '--slurp')?.flatMap(p => p.workflows),
    installedLabels: api('labels?per_page=100', '--paginate', '--slurp')?.flat().map(l => l.name),
    token: api('actions/secrets?per_page=100', '--paginate', '--slurp')?.some(p =>
      p.secrets.some(s => s.name === 'COPILOT_ASSIGNMENT_TOKEN')),
    agent,
    rules: api(`rules/branches/${branch}`, '--paginate', '--slurp')?.flat(),
    classic: api(`branches/${branch}/protection`)
  });
  console.log(`${repo} (${defaultBranchRef.name})`);
  console.log(`Local policy: ${policy.factory.name} / ${policy.factory.autonomy} / ${policy.hash.slice(0, 12)}`);
  if (deployedPolicy) console.log(`Default branch: ${deployedPolicy.factory.autonomy} / ${deployedPolicy.hash.slice(0, 12)}`);
  console.log(`Lifecycle: ${Object.entries(policy.labels).map(([role, name]) => `${role}=${name}`).join(', ')}`);
  for (const row of rows) console.log(`${row.state} | ${row.name} | ${row.next}`);
  console.log('Manual | Confirm Copilot code review, status sources, assignment identity and app-specific verification on a pilot PR.');
  console.log('Info | Code Scanning uses the GitHub repository threshold for security alerts (default: High and Critical).');
  if (rows.some(row => row.state !== 'Ready')) process.exitCode = 1;
}

module.exports = { assess };
