import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  ROOT,
  createContext,
  createGitHub,
  makePR,
  scenarioDefinition
} from './helpers/harness.js';

const require = createRequire(import.meta.url);
const {
  parseFactory,
  policy,
  labelCatalog,
  types
} = require('../../.github/scripts/factory.cjs');
const labels = require('../../.github/scripts/labels.cjs');
const { catalog, changes } = labels;
const readiness = require('../../.github/scripts/readiness.cjs');
const { instructions } = require('../../.github/scripts/conventions.cjs');
const {
  checkPolicyChange,
  assess
} = require('../../.github/scripts/reviewability.cjs');
const { regressions } = require('../../.github/scripts/maintainability.cjs');
const { parseReport } = require('../../.github/scripts/triage.cjs');
const source = readFileSync(join(ROOT, 'factory', 'FACTORY.md'), 'utf8');

describe('factory definition', () => {
  it('does not treat an unavailable label inventory as an empty repository', () => {
    const rows = readiness.assess({ workflows: [] });
    expect(rows.find((r) => r.name === 'Managed labels').state).toBe('Unknown');
    expect(
      rows.find((r) => r.name === 'Label colors and descriptions').state
    ).toBe('Unknown');
  });

  it('defines every label once and keeps forms, labeler and triage on catalog names', () => {
    const { allResults, repairs, blocked, superseded } = labels;
    const names = catalog().map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    for (const { name, color, description, renamedFrom } of catalog()) {
      expect(color, name).toMatch(/^[0-9A-F]{6}$/);
      expect(description.length, name).toBeGreaterThan(0);
      expect(description.length, name).toBeLessThanOrEqual(100);
      for (const old of renamedFrom) expect(names).not.toContain(old);
    }
    expect(labelCatalog.types.map((t) => t.name).sort()).toEqual(
      [...types].sort()
    );
    expect(Object.keys(labelCatalog['issue-status']).sort()).toEqual(
      Object.keys(policy.labels).sort()
    );
    const legacy = /^(needs-metadata|test-required|docs-required)$/;
    const used = [
      ...allResults.filter((n) => !legacy.test(n)),
      ...repairs,
      blocked,
      superseded,
      'human-review-needed',
      ...Object.keys(
        parse(readFileSync(join(ROOT, '.github/labeler.yml'), 'utf8'))
      )
    ];
    const forms = join(ROOT, '.github', 'ISSUE_TEMPLATE');
    for (const file of readdirSync(forms).filter((f) => f !== 'config.yml')) {
      const form = parse(readFileSync(join(forms, file), 'utf8'));
      used.push(...(form.labels ?? []));
      const kind = form.body.find(({ id }) => id === 'kind');
      used.push(...(kind?.attributes.options ?? []));
    }
    for (const name of used) expect(names, name).toContain(name);
    const prompt = readFileSync(
      join(ROOT, '.github/workflows/issue-triage.md'),
      'utf8'
    );
    for (const type of types)
      expect(prompt).toMatch(new RegExp(`\\b${type}\\b`));
  });

  it('renames an earlier label in place instead of creating a duplicate', () => {
    const installed = catalog().filter((l) => l.name !== 'feat');
    installed.push({
      name: 'Enhancement',
      color: 'a2eeef',
      description: 'Old'
    });
    const [rename] = changes(installed);
    expect(rename).toMatchObject({
      action: 'rename',
      from: 'Enhancement',
      name: 'feat'
    });
    expect(changes([...installed, { ...rename }])).toEqual([]);
  });

  it('plans only missing or drifted managed labels and converges after provisioning', () => {
    const installed = catalog().filter((l) => l.name !== 'remediation-blocked');
    installed.push({
      name: 'team-owned',
      description: 'Custom',
      color: 'aaaaaa'
    });
    installed.find((l) => l.name === 'lint-remediation').description =
      'Old relay';
    installed.find((l) => l.name === 'bug').color = 'ffffff';
    const plan = changes(installed);
    expect(plan.map(({ action, name }) => `${action} ${name}`).sort()).toEqual([
      'create remediation-blocked',
      'edit bug',
      'edit lint-remediation'
    ]);
    const rows = readiness.assess({
      workflows: [],
      installedLabels: installed
    });
    expect(rows.find((r) => r.name === 'Managed labels').next).toContain(
      'remediation-blocked'
    );
    expect(
      rows.find((r) => r.name === 'Label colors and descriptions').next
    ).toContain('lint-remediation');
    expect(changes([...installed, ...plan])).toEqual([]);
  });

  it('gives the coding agent the configured limits and closing link', () => {
    const config = parseFactory(
      scenarioDefinition.replace('preferred-lines: 200', 'preferred-lines: 150')
    );
    expect(instructions(12, config)).toContain('Closes #12');
    expect(instructions(12, config)).toContain('Aim for 150');
  });

  it('rejects the removed PR conventions block', () => {
    expect(() =>
      parseFactory(
        scenarioDefinition.replace(
          'quality:',
          'conventions:\n  commits: { conventional: true }\nquality:'
        )
      )
    ).toThrow();
  });

  it('binds policy to validated settings, not prose, line endings or map order', () => {
    const { hash, ...definition } = policy;
    const reversed = Object.fromEntries(Object.entries(definition).reverse());
    const render = () => `---\n${stringify(reversed)}---\nChanged guidance`;
    expect(parseFactory(render().replaceAll('\n', '\r\n')).hash).toBe(hash);
    reversed.labels = {
      ...definition.labels,
      authorized: 'go-for-implementation'
    };
    expect(parseFactory(render()).hash).not.toBe(hash);
  });

  it.each([[[]], [['security']], [['factory']], [['security', 'factory']]])(
    'accepts optional approval topics %j',
    (optional) => {
      let definition = scenarioDefinition;
      for (const area of ['security', 'factory']) {
        if (!optional.includes(area))
          definition = definition.replace(`    - ${area}\n`, '');
      }
      const areas =
        parseFactory(definition).delegation['require-human-approval'];
      for (const area of ['security', 'factory'])
        expect(areas.includes(area)).toBe(optional.includes(area));
    }
  );

  it.each([
    'authentication',
    'authorization',
    'payments',
    'infrastructure',
    'database-migrations',
    'customer-data'
  ])('rejects a policy without mandatory topic %s', (area) => {
    expect(() =>
      parseFactory(scenarioDefinition.replace(`    - ${area}\n`, ''))
    ).toThrow('cannot remove mandatory human-review areas');
  });

  it.each([
    ['version: 1', 'version: 2'],
    ['version: 1', 'version: 1\nversion: 1'],
    ['version: 1', 'version: 1\nextra: false'],
    ['autonomy: autonomous', 'autonomy: unchecked'],
    ['auto-classify: true', 'auto-classify: "false"'],
    ['needs-clarification', 'needs-planning'],
    ['agent-approved', 'docs'],
    ['agent-approved', 'review-completed'],
    ['agent-approved', 'frontend'],
    ['agent-approved', 'duplicate'],
    ['coverage-threshold: 80', 'coverage-threshold: 101'],
    ['max-attempts: 1', 'max-attempts: 0'],
    ['preferred-lines: 200', 'preferred-lines: 400'],
    ['risk: [low, medium]', 'risk: [high]'],
    ['types: [feat', 'types: [investigation'],
    ['[investigation, question]', '[investigation, bug]'],
    ['[investigation, question]', '[question]'],
    ['Scope, Acceptance criteria', 'Scope'],
    ['Problem, Audience', 'Problem, Problem'],
    ['- authentication', '- optional'],
    ['max-depth: 4', '']
  ])('rejects invalid or ambiguous %s', (original, invalid) => {
    expect(() =>
      parseFactory(scenarioDefinition.replace(original, invalid))
    ).toThrow();
  });

  it('rejects missing policy and malformed or incomplete staged output', () => {
    expect(() => parseFactory('# explanation only')).toThrow('frontmatter');
    const item = { type: 'noop', message: '{"readiness":"ready"}' };
    for (const output of [
      { items: [item] },
      { items: [item, item] },
      { errors: ['missing'], items: [item] }
    ]) {
      expect(() => parseReport(JSON.stringify(output))).toThrow();
    }
  });

  it('validates the candidate blob with trusted code and requires a separate human on this head', async () => {
    const pr = makePR();
    pr.user = { login: 'author' };
    const github = createGitHub({ pulls: [pr] });
    const files = [{ filename: 'factory/FACTORY.md', sha: 'blob' }];
    const check = () =>
      checkPolicyChange({ github, context: createContext(), pr, files });
    const blob = (text) => ({
      data: {
        encoding: 'base64',
        content: Buffer.from(text).toString('base64')
      }
    });
    github.rest.git.getBlob = vi
      .fn()
      .mockResolvedValueOnce(blob('invalid'))
      .mockResolvedValue(blob(source));
    await expect(check()).rejects.toThrow('frontmatter');
    const review = {
      user: { login: 'author', type: 'User' },
      state: 'APPROVED',
      commit_id: pr.head.sha
    };
    github.rest.pulls.listReviews = async () => ({ data: [review] });
    github.rest.repos.getCollaboratorPermissionLevel = async () => ({
      data: { permission: 'write' }
    });
    await expect(check()).rejects.toThrow('independent');
    review.user.login = 'reviewer';
    review.commit_id = 'previous';
    await expect(check()).rejects.toThrow('independent');
    review.commit_id = pr.head.sha;
    await check();
    expect(github.rest.git.getBlob).toHaveBeenLastCalledWith(
      expect.objectContaining({ file_sha: 'blob' })
    );
    Object.assign(files[0], {
      filename: 'other.md',
      previous_filename: 'factory/FACTORY.md',
      status: 'renamed'
    });
    await expect(check()).rejects.toThrow('cannot be removed or renamed');
    files.push({ filename: 'apps/demo/main.js' });
    await expect(check()).rejects.toThrow('separately');
  });

  it('requires independent review for changes to the relocated schema', async () => {
    const pr = makePR();
    const github = createGitHub({ pulls: [pr] });
    await expect(
      checkPolicyChange({
        github,
        context: createContext(),
        pr,
        files: [{ filename: 'factory/factory.schema.json' }]
      })
    ).rejects.toThrow('independent');
  });

  it('enforces custom review and JS limits against the same diff', async () => {
    const pr = { ...makePR(), changed_files: 1 };
    const github = createGitHub({ pulls: [pr] });
    github.rest.pulls.listFiles = async () => ({
      data: [{ filename: 'apps/demo/README.md', additions: 12, deletions: 2 }]
    });
    const limits = {
      'preferred-lines': 5,
      'justification-above': 10,
      'approval-above': 20
    };
    const result = await assess({
      github,
      pr,
      context: createContext(),
      limits
    });
    expect(result.errors[0]).toContain('Size justification');
    const js = 'function f(x) { if (x) { if (x.a) return 1; } }';
    const strict = { 'max-complexity': 2, 'max-depth': 1 };
    expect(regressions('', js, 'app.js', strict).map((m) => m.ruleId)).toEqual([
      'complexity',
      'max-depth'
    ]);
    expect(regressions(js, js, 'app.js', strict)).toEqual([]);
  });
});
