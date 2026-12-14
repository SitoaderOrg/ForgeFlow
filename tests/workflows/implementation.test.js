import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const readiness = require('../../.github/scripts/readiness.cjs');
const gate = 'gate-acceptance.lock.yml';

describe('repository readiness', () => {
  it('distinguishes hidden settings from absent rules and disabled workflows', () => {
    const rows = readiness.assess({
      workflows: [gate],
      deployed: [
        { path: `.github/workflows/${gate}`, state: 'disabled_manually' }
      ],
      rules: [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'pr-quality' }] }
        }
      ],
      classic: {},
      token: undefined
    });
    const states = Object.fromEntries(rows.map((r) => [r.name, r.state]));
    expect(states).toMatchObject({
      'Active workflows': 'Missing',
      'Assignment secret name': 'Unknown',
      'Required: pr-quality': 'Ready',
      'Required: gate/acceptance': 'Missing',
      'Human approval rule': 'Missing'
    });
  });
});
