---
version: 1
factory:
  name: ForgeFlow
  autonomy: autonomous
intake:
  auto-triage: true
  auto-classify: true
  conversational-clarification: true
delegation:
  trusted-authors: [write, maintain, admin]
  types: [bug, documentation, enhancement]
  complexity: [small, medium]
  risk: [low, medium]
  require-human-approval:
    - authentication
    - authorization
    - payments
    - infrastructure
    - database-migrations
    - customer-data
    - security
    - factory
labels:
  clarification: needs-info
  planning: needs-planning
  approval: needs-approval
  authorized: ready-for-agent
conventions:
  branches:
    allowed-prefixes: [feat, fix, docs, test, refactor, chore, ci, sample]
    agent-prefixes: [copilot]
  commits:
    conventional: true
  pull-requests:
    conventional-title: true
    require-linked-issue: true
    require-acceptance-evidence: true
    require-review-guide: true
quality:
  coverage-threshold: 80
  max-complexity: 12
  max-depth: 4
reviewability:
  preferred-lines: 200
  justification-above: 400
  approval-above: 800
remediation:
  enabled: true
  max-attempts: 1
---

# ForgeFlow

Turn a clear user outcome into a small, independently verified change. Only
the validated YAML above sets runtime policy. The prose explains the rules;
it cannot grant permissions. Review changes to this definition separately.

## Who decides?

| Mode | What can start automatically? |
| --- | --- |
| `assisted` | Nothing. A maintainer authorizes each issue. |
| `selective` | Only small, low-risk work within the allowlists above. |
| `autonomous` | Also explicitly listed medium complexity or medium risk. |

The lists narrow, never extend, each mode. A trusted human must author the
issue. Automatic work needs one identified app, verifiable numbered criteria,
no competing implementation, no unresolved decisions and a confident
assessment. Severity determines urgency, not permission. Escalate incidents,
high risk, sensitive areas and uncertain work. Split large changes.

## Issue lifecycle

| Label role | Meaning and next action |
| --- | --- |
| `clarification` | Answer the blocking questions and put the agreement in the issue body. |
| `planning` | Resolve the design or split into independently deliverable issues. |
| `approval` | A maintainer must decide. Clear blockers before authorizing. |
| `authorized` | Policy or a maintainer authorized this exact issue. Removing it withdraws authorization. |

Only a maintainer with write access can manually authorize work by applying
the configured label. Neither a comment nor a classification label authorizes
implementation. Wait for merged prerequisite PRs, never just a closed issue.

## Definition of done

Copilot implements only the contract. Keep related tests and documentation
together; report unrelated discoveries separately. Check metadata, lint,
build, tests, security and documentation. Review the actual diff and verify
each acceptance criterion independently. Only a human approves and merges
the parent PR. These safeguards are not optional policy switches.

See [setup, label mappings and recovery](docs/intent-to-acceptance.md).
