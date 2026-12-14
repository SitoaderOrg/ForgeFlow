import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ROOT,
  loadAgentFrontmatter,
  loadWorkflow,
  runScript
} from './helpers/harness.js';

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

  it('stages one read-only assessment and publishes only after detection', () => {
    expect(frontmatter.on.workflow_dispatch.inputs.snapshot.required).toBe(
      true
    );
    expect(frontmatter.if).toContain("github.actor == 'github-actions[bot]'");
    expect(frontmatter.permissions.issues).toBe('read');
    expect(frontmatter.on.label_command).toBeUndefined();
    expect(frontmatter['safe-outputs'].staged).toBe(true);
    expect(frontmatter['safe-outputs']['add-labels']).toBeUndefined();
    expect(frontmatter['safe-outputs']['add-comment']).toBeUndefined();
    expect(frontmatter['safe-outputs']['assign-to-agent']).toBeUndefined();
    const publisher = frontmatter.jobs.conclusion['pre-steps'].find(
      (s) => s.env?.RESULT
    );
    expect(publisher.env.RESULT).toContain("needs.agent.result == 'success'");
    expect(publisher.env.RESULT).toContain(
      "needs.detection.result == 'success'"
    );
    expect(publisher.env.RESULT).toContain("detection_success == 'true'");
  });

  it('retries inside detection and blocks publication if no verdict arrives', async () => {
    const { detection, conclusion } = loadWorkflow(
      'issue-triage.lock.yml'
    ).jobs;
    const execute = detection.steps.findIndex(
      (step) => step.id === 'detection_agentic_execution'
    );
    expect(execute).toBeGreaterThan(0);
    const setup = detection.steps.slice(0, execute).map((step) => step.run);
    expect(setup.join('\n')).toMatch(
      /THREAT_DETECTION_RETRIES=1\b.*>>.*\$GITHUB_ENV/
    );
    const publisher = conclusion.steps.find((step) => step.env?.RESULT);
    const { core } = await runScript(publisher.with.script, {
      env: { RESULT: '' }
    });
    expect(core.failed).toEqual([
      'Triage evidence unavailable. No work authorized.'
    ]);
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
