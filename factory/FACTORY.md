---
# Active policy. Edit these settings to change factory behavior.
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
  types: [bug, documentation, enhancement, engineering]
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
contracts:
  issues:
    non-implementation: [investigation, question]
    required: [Expected outcome, Scope, Acceptance criteria]
    types:
      bug: [Steps to reproduce, Actual behavior]
      documentation: [Problem, Audience]
      enhancement: [Problem]
      engineering: [Problem, Behavior to preserve]
  pull-requests:
    required: [Summary, Verification]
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

# What these settings mean

Only the YAML between the `---` lines sets runtime policy. The text below
explains it. For routine changes, edit the YAML and run `npm run factory:check`
from the repository root. The [schema](factory.schema.json) defines the allowed
keys and values; it does not need to change when you select a supported value.

## Who decides?

| Autonomy | When can Copilot start without a maintainer's approval? |
| --- | --- |
| `assisted` | Never. Triage can still run, but a maintainer must authorize implementation. |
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

Anyone can submit incomplete work. Before automatic or manual authorization,
use exactly one implementation label from `contracts.issues.types`. Supply
the shared headings and that type's additional headings. Scope names the
affected area and exclusions. Use numbered checkboxes under Acceptance criteria.
`non-implementation` classifications never authorize work. Only the
`delegation.types` subset of implementation types can start automatically.

## Where policy is enforced

`npm run factory:check` parses and validates the frontmatter; it does not run
the gates. Workflows load the trusted default-branch definition through
`.github/scripts/factory.cjs`. Changing a setting changes the policy fingerprint:
reapprove active contracts and recheck PRs after deployment.

| Settings | Consumer and effect |
| --- | --- |
| `factory.name` | Display name in policy diagnostics, not an authorization rule. |
| `factory.autonomy`, `intake`, `delegation`, `labels` | Issue routing, triage, approval and assignment decide whether work can start. |
| `contracts` | Required Markdown sections for implementation issues and application PRs, independent of the authoring tool. |
| `conventions` | Assignment sends concrete instructions. [PR metadata](../docs/metadata.md) independently checks branch, commits, title, implementation link, AC references and guide. |
| `quality` | Lint checks new JS complexity and nesting regressions; supported test runners enforce coverage. |
| `reviewability` | Metadata counts handwritten lines, checks the guide exception, size justification and human approval. |
| `remediation` | Pipeline and repair dispatchers limit automatic repairs; they do not disable checks. |

PR switches control metadata preflight, not the independent acceptance gate.
An approved implementation still needs a valid contract and verified outcomes.
GitHub branch protection and required statuses are separate repository settings.
PR result labels are a visual summary, not authorization or merge checks.
Preview the [managed labels](../docs/intent-to-acceptance.md#repository-labels)
before synchronizing a repository.

## Definition of done

Copilot implements only the contract. Keep related tests and documentation
together; report unrelated discoveries separately. Check metadata, lint,
build, tests and documentation. Review the actual diff and verify each
acceptance criterion independently. Run security last on the accepted
commit. A new commit requires fresh evidence. Only a human approves and merges
the parent PR. These safeguards are not optional policy switches.

See [setup, label mappings and recovery](../docs/intent-to-acceptance.md).
