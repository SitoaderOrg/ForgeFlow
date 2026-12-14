const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, appendFileSync } = require('node:fs');

// Compare against the merge base, not the tip of a target branch that may have advanced.
function changedLines(patch) {
  const ranges = new Map();
  let current;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) current = undefined;
    if (!current && line.startsWith('+++ ')) {
      const name = line.slice(4).replace(/\t$/, '');
      if (name === '/dev/null') continue;
      if (!name.startsWith('b/')) throw new Error('Cannot interpret a changed file path.');
      current = [];
      ranges.set(name.slice(2), current);
    }
    const hunk = /^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const [, start, count = '1'] = hunk;
      if (count !== '0') current.push([Number(start), Number(start) + Number(count) - 1]);
    }
  }
  return ({ artifactLocation, region }) => {
    const file = decodeURIComponent(artifactLocation?.uri || '').replace(/^\.\//, '');
    if (!file || /^(?:\/|[a-z]+:)|(?:^|\/)\.\.(?:\/|$)/i.test(file) ||
        !Number.isInteger(region?.startLine) || region.startLine < 1) {
      throw new Error('Cannot map a finding to a repository file and line.');
    }
    return ranges.get(file)?.some(([start, end]) =>
      start <= (region.endLine ?? region.startLine) && end >= region.startLine);
  };
}

function findings(runs, min, changed) {
  if (!runs?.length || !Number.isFinite(min)) throw new Error('Missing analysis or invalid severity threshold.');
  const lines = [];
  for (const run of runs) {
    const rules = new Map([run.tool.driver, ...(run.tool.extensions || [])]
      .flatMap(tool => tool.rules || []).map(rule => [rule.id, rule]));
    for (const result of run.results) {
      if (!rules.has(result.ruleId)) throw new Error('Missing finding rule metadata.');
      const severity = Number(rules.get(result.ruleId).properties?.['security-severity'] ?? 0);
      if (!Number.isFinite(severity)) throw new Error('Invalid finding severity.');
      if (severity < min) continue;
      const locations = result.locations.map(l => l.physicalLocation);
      if (!locations.length) throw new Error('Finding has no location.');
      // A new flow may end in an unchanged file. Include the changed step, not the old endpoint.
      const steps = (result.codeFlows || []).flatMap(flow => flow.threadFlows.flatMap(thread =>
        thread.locations.map(step => step.location?.physicalLocation).filter(Boolean)));
      const hit = changed ? [...locations, ...steps].find(changed) : locations[0];
      if (hit) lines.push(`- [${result.ruleId}] severity ${severity}: ${result.message.text.replace(/[\r\n]+/g, ' ')} (${hit.artifactLocation.uri}:${hit.region.startLine})`);
    }
  }
  return lines;
}

if (require.main === module) {
  const { LANGUAGE, BASE_SHA, PR_GATE, CODEQL_MIN_SECURITY_SEVERITY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  let changed;
  if (PR_GATE === 'true') {
    if (!/^[a-f0-9]{40}$/.test(BASE_SHA)) throw new Error('Missing or invalid PR base SHA.');
    const patch = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff',
      '--find-renames', '--no-color', '-U0', `${BASE_SHA}...HEAD`, '--'],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    changed = changedLines(patch);
  }
  const lines = process.argv.slice(2).flatMap(file => findings(JSON.parse(readFileSync(file, 'utf8')).runs,
    Number(CODEQL_MIN_SECURITY_SEVERITY), changed));
  const text = lines.map(line => `${line}\n`).join('');
  writeFileSync(`codeql-findings-${LANGUAGE}.txt`, text);
  appendFileSync(GITHUB_OUTPUT, `count=${lines.length}\n`);
  appendFileSync(GITHUB_STEP_SUMMARY, `### CodeQL (${LANGUAGE}): ${lines.length} finding(s) in ${changed ? 'the PR diff' : 'the repository'} at severity >= ${CODEQL_MIN_SECURITY_SEVERITY}\n${text}`);
}

module.exports = { changedLines, findings };
