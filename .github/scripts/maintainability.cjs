const { execFileSync } = require('node:child_process');
const { Linter } = require('eslint');
const { policy } = require('./factory.cjs');

const linter = new Linter();
function findings(source, file, limits) {
  const messages = linter.verify(source, {
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } },
    rules: {
      complexity: ['error', limits['max-complexity']],
      'max-depth': ['error', limits['max-depth']],
      'no-duplicate-imports': 'error',
      'no-dupe-else-if': 'error'
    }
  }, { filename: file, allowInlineConfig: false });
  const fatal = messages.find(m => m.fatal);
  if (fatal) throw new Error(`${file}:${fatal.line}: ${fatal.message}`);
  return messages;
}

function metric(message) {
  const match = /^(.*(?:complexity of |nested too deeply \())(\d+)(.*)$/i.exec(message);
  return match ? { key: match[1] + match[3], value: Number(match[2]) } : { key: message, value: 1 };
}

// Match by rule and function rather than line number. Do not penalize a
// reduction that still leaves an existing function above the threshold.
function regressions(before, after, file, limits = policy.quality) {
  const baseline = findings(before, file, limits).map(m => ({ ruleId: m.ruleId, ...metric(m.message) }))
    .sort((a, b) => a.value - b.value);
  return findings(after, file, limits).filter(m => {
    const { key, value } = metric(m.message);
    const old = baseline.findIndex(b => b.ruleId === m.ruleId && b.key === key && b.value >= value);
    if (old < 0) return true;
    baseline.splice(old, 1);
    return false;
  });
}

if (require.main === module) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const base = process.argv[2];
  const files = git('diff', '--no-renames', '--name-status', '-z', '--diff-filter=AM', base, 'HEAD', '--', 'apps').split('\0');
  for (let i = 0; i < files.length - 1; i += 2) {
    const file = files[i + 1];
    if (!/\.(?:[cm]?js|jsx)$/i.test(file)) continue;
    const before = files[i] === 'A' ? '' : git('show', `${base}:${file}`);
    for (const m of regressions(before, git('show', `HEAD:${file}`), file)) {
      console.error(`${file}:${m.line} ${m.message} (${m.ruleId})`);
      process.exitCode = 1;
    }
  }
}

module.exports = { regressions };
