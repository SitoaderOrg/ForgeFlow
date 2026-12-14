import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { scenarioDefinition } from './helpers/harness.js';

const require = createRequire(import.meta.url);
const { parseFactory, policy } = require('../../.github/scripts/factory.cjs');

describe('factory definition', () => {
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

  it.each([
    ['version: 1', 'version: 2'],
    ['version: 1', 'version: 1\nversion: 1'],
    ['version: 1', 'version: 1\nextra: false'],
    ['autonomy: autonomous', 'autonomy: unchecked'],
    ['auto-classify: true', 'auto-classify: "false"'],
    ['needs-info', 'needs-planning'],
    ['ready-for-agent', 'documentation'],
    ['coverage-threshold: 80', 'coverage-threshold: 101'],
    ['max-attempts: 1', 'max-attempts: 0'],
    ['preferred-lines: 200', 'preferred-lines: 400'],
    ['risk: [low, medium]', 'risk: [high]'],
    ['- authentication', '- optional'],
    ['max-depth: 4', '']
  ])('rejects invalid or ambiguous %s', (original, invalid) => {
    expect(() =>
      parseFactory(scenarioDefinition.replace(original, invalid))
    ).toThrow();
  });
});
