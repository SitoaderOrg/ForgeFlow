import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ROOT, loadAgentFrontmatter, loadWorkflow } from './helpers/harness.js';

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

describe('pull request auto-labeling', () => {
  const workflow = loadWorkflow('auto-label.yml');
  const labeler = parse(
    fs.readFileSync(path.join(ROOT, '.github', 'labeler.yml'), 'utf8')
  );

  it('uses pull_request_target to label fork PRs without checking out PR code', () => {
    expect(workflow.on.pull_request_target.types).toEqual([
      'opened',
      'reopened',
      'synchronize',
      'ready_for_review'
    ]);
    expect(workflow.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write'
    });
    const steps = workflow.jobs.label.steps;
    expect(steps).toHaveLength(1);
    expect(steps[0].uses).toBe('actions/labeler@v6');
    expect(steps[0].with['sync-labels']).toBe(false);
  });

  it('only uses existing labels and maps each to specific path patterns', () => {
    expect(Object.keys(labeler).sort()).toEqual(
      [
        'agentic-workflows',
        'dependencies',
        'documentation',
        'javascript'
      ].sort()
    );
    for (const [label, rules] of Object.entries(labeler)) {
      expect(existingLabels.has(label), `${label} exists`).toBe(true);
      expect(rules).toHaveLength(1);
      expect(
        rules[0]['changed-files'][0]['any-glob-to-any-file']
      ).not.toHaveLength(0);
    }
  });
});
