import { describe, expect, it } from 'vitest';
import { loadAgentFrontmatter } from './helpers/harness.js';

const existingLabels = new Set([
  'accessibility',
  'agentic-workflows',
  'bug',
  'dependencies',
  'documentation',
  'duplicate',
  'enhancement',
  'good first issue',
  'help wanted',
  'invalid',
  'javascript',
  'needs-approval',
  'needs-info',
  'needs-planning',
  'question'
]);

describe('issue triage', () => {
  const frontmatter = loadAgentFrontmatter('issue-triage.md');

  it('reassesses blocked issue body edits without authorizing implementation', () => {
    expect(frontmatter.on.issues.types).toEqual(['opened', 'edited']);
    expect(frontmatter.if).toContain('github.event.changes.body');
    expect(frontmatter.if).toContain(
      "!contains(github.event.issue.labels.*.name, 'ready-for-agent')"
    );
    expect(frontmatter.on.label_command).toBeUndefined();
    expect(frontmatter['safe-outputs']['add-labels']['issue-intent']).toBe(
      true
    );
    expect(frontmatter['safe-outputs']['add-labels'].max).toBe(2);
    expect(frontmatter['safe-outputs']['add-comment'].max).toBe(1);
    expect(frontmatter['safe-outputs']['assign-to-agent']).toBeUndefined();
    for (const label of frontmatter['safe-outputs']['add-labels'].allowed) {
      expect(existingLabels.has(label), `${label} exists`).toBe(true);
    }
  });
});
