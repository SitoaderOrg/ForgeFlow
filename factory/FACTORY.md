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
  types: [feat, bug, docs, refactor, perf, test, build, ci, chore]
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
  clarification: needs-clarification
  planning: needs-planning
  approval: needs-approval
  authorized: agent-approved
contracts:
  issues:
    non-implementation: [investigation, question]
    required: [Expected outcome, Scope, Acceptance criteria]
    types:
      feat: [Problem]
      bug: [Steps to reproduce, Actual behavior]
      docs: [Problem, Audience]
      refactor: [Problem, Behavior to preserve]
      perf: [Problem, Current measurement, Behavior to preserve]
      test: [Problem]
      build: [Problem, Behavior to preserve]
      ci: [Problem, Behavior to preserve]
      chore: [Problem, Behavior to preserve]
  pull-requests:
    required: [Summary, Verification]
conventions:
  branches:
    allowed-prefixes: [feat, fix, docs, test, refactor, perf, build, chore, ci, sample, copilot]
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
  max-attempts: 3
---

# What these settings mean

**To use the factory, open a GitHub issue; you don't need to edit this file.** Describe the outcome, what's in and out of scope, and how someone can verify it. ForgeFlow triages eligible issues. Read **Next** in the issue comment: it tells you whether to clarify, plan, get approval, or wait for Copilot. When implementation is authorized and prerequisites are delivered, Copilot is assigned. A human still decides whether to merge the resulting pull request (PR).

**To configure the factory, edit only the YAML between the `---` lines.** It contains this repository's active choices. The reference below explains what else you can choose. For example, `delegation.risk` means the `risk` line **inside** `delegation`, not a new YAML key named `delegation.risk`. Use `true` or `false` without quotes for switches; lists such as `[low, medium]` contain distinct values.

| I want to know... | Go to |
| --- | --- |
| Who decides whether coding can start? | [Autonomy](#who-decides) and [delegation](#which-issues-can-start-automatically) |
| What happens when I open an issue? What do the labels mean? | [Intake and labels](#issue-lifecycle) |
| What should I put in an issue or PR? | [Contracts](#what-must-the-issue-or-pr-contain) |
| What will be checked or repaired? | [Conventions](#how-should-branches-commits-and-prs-be-written) and [quality, size and repairs](#what-happens-during-verification) |
| How do I safely change a setting? | [Changing policy](#how-to-change-policy) |

## Who decides?

| Field | Allowed values | What it controls |
| --- | --- | --- |
| `version` | The integer `1` | The policy **format**, not a revision counter. Leave it at `1` when changing settings. |
| `factory.name` | 1-64 characters; start with an ASCII letter or digit, then letters, digits, spaces, `.`, `_` or `-` | Display name in policy diagnostics. It does not rename the repository or grant permissions. |
| `factory.autonomy` | `assisted`, `selective`, `autonomous` | Who may authorize the **start of implementation**. It does not switch triage on or off, waive verification, or authorize merge. |

| Autonomy | Can an issue start without a maintainer's approval? |
| --- | --- |
| `assisted` | **No.** Triage can still classify the issue and explain what's missing. A maintainer must authorize implementation. |
| `selective` | **Only small, low-risk work**, and only when it also meets the delegation rules below. |
| `autonomous` | **Also medium complexity or medium risk**, but only if explicitly listed under `delegation`. High risk is never eligible for automatic assignment. |

## Issue lifecycle

| Field | Allowed values | What happens when enabled |
| --- | --- | --- |
| `intake.auto-triage` | `true` / `false` | A human opening an eligible issue or editing its title or body triggers triage. If a known work type is missing required fields, ForgeFlow can request them without an AI run. Turning it off leaves manual authorization available. |
| `intake.auto-classify` | `true` / `false` | Triage adds a work-type label when confident and no type is present. It doesn't overwrite a person's choice. When off, an implementation type must already be supplied, for example by an issue form, for automatic authorization. |
| `intake.conversational-clarification` | `true` / `false` | With auto-triage on, the issue author's reply on a clarification request can trigger another assessment. Put the agreed answer **in the issue body**; a reply cannot authorize coding. |

**A type label describes the work; an issue status label tells you whose turn it is.** `bug` plus `needs-clarification` means “this is a bug fix; the author needs to act,” not “assign Copilot.”

| Field | Configured label above | Who acts next |
| --- | --- | --- |
| `labels.clarification` | `needs-clarification` | Author: answer the questions and update the issue body. |
| `labels.planning` | `needs-planning` | Author and maintainers: resolve the design or split the work into independently deliverable issues. |
| `labels.approval` | `needs-approval` | Maintainer with write access: review the contract, resolve and clear blockers, then apply the authorization label if appropriate. |
| `labels.authorized` | `agent-approved` | ForgeFlow verifies who authorized this exact issue and waits for prerequisite PRs to merge into the default branch before assigning Copilot. The label alone is not proof of approval; removing it withdraws authorization. |

To rename an issue status label, change its **value**, not the field name. Label names and protected area names use 1-50 characters: start with a lowercase ASCII letter, then use lowercase letters, digits, `:`, `_` or `-`. The four issue status labels must be distinct and cannot use classification, area, protected-area, gate or GitHub's default label names. Add the old name under `renamed-from` in [labels.yml](labels.yml) to rename the existing label in place. [Provision new labels and reconcile open issues](../docs/intent-to-acceptance.md#repository-labels); editing YAML does not rename labels in GitHub.

## Which issues can start automatically?

`delegation` is a set of **and** conditions. The author, work type, complexity **and** risk must all qualify under the chosen autonomy. Narrowing a list affects automatic authorization, not who may file an issue. An empty list for any of the first four fields means no issue can meet that condition.

| Field | Allowed values | Effect on assignment |
| --- | --- | --- |
| `delegation.trusted-authors` | Any subset of `write`, `maintain`, `admin` | GitHub repository **roles of human issue authors**, not usernames. For example, `[maintain, admin]` excludes authors who have only write access from automatic authorization. |
| `delegation.types` | Any subset of `feat`, `bug`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` | Which implementation types may start automatically. Remove `bug` here to require a maintainer for bug fixes; valid bug reports can still be filed and triaged. Protected topics such as `factory` and `infrastructure` still apply to `build` and `ci` work. |
| `delegation.complexity` | Any subset of `small`, `medium` | How large a task may be for automatic assignment. `[small]` excludes medium work even in autonomous mode. Triage can report `large` and request planning; `large` is not a valid policy value here. |
| `delegation.risk` | Any subset of `low`, `medium` | How much risk is eligible. `[low]` requires a decision for medium-risk work. `high` and `unknown` can be assessment results, not permissions you can add to this list. |
| `delegation.require-human-approval` | All eight protected topics below, plus optional additional names using the label-name format above | A match blocks automatic authorization **even if every other condition passes**. These are topics, not file globs. Triage considers the affected areas, issue labels and issue wording. |

The eight mandatory topics are `authentication` (sign-in and identity), `authorization` (who can do what), `payments` (handling money), `infrastructure` (systems the app runs on), `database-migrations` (changes to stored data or its structure during migration), `customer-data` (handling customer records), `security` (security-sensitive work), and `factory` (ForgeFlow itself). Add a topic such as `payroll` to protect it; you cannot remove the mandatory eight.

**Example:** A small, low-risk sorting bug from a trusted author can qualify. An otherwise identical sign-in bug cannot: `authentication` requires a maintainer. Neither starts on the strength of the `bug` label. Automatic work also needs a complete issue naming one existing app, a confident assessment, verifiable dependencies and no competing implementation. Urgency does not grant permission.

## What must the issue or PR contain?

The **contract** is what the agent must deliver and what the independent acceptance check will verify. Anyone may open an incomplete issue. These requirements matter **before authorization**, not before someone can ask for help.

| Field | Allowed values | Meaning |
| --- | --- | --- |
| `contracts.issues.required` | Any subset of `Expected outcome`, `Scope`, `Acceptance criteria`, `Context` that includes `Acceptance criteria` | Headings shared by implementation issues. Describe the observable result, boundaries and exclusions. Give each criterion a distinct checkbox such as `- [ ] AC1: Sorting preserves the selected row.` |
| `contracts.issues.types` | Exactly nine keys: `feat`, `bug`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` | Each key lists the extra headings for that type. Choose from `Problem`, `Steps to reproduce`, `Actual behavior`, `Audience`, `Behavior to preserve`, `Current measurement`. An empty list adds no headings beyond the shared ones. Before authorization the issue needs exactly one implementation type. |
| `contracts.issues.non-implementation` | Both `investigation` and `question` | Research or an answer, not an implementation assignment. Version 1 accepts no other names here; older policies that omit the field use the same pair. |
| `contracts.pull-requests.required` | `[Summary]` or both `Summary` and `Verification` | Required sections in the implementation PR description. Explain what changed and why under `Summary` (at least 20 characters). Under `Verification`, record checks and results or say what was not verified. Dropping that heading does not disable testing or acceptance. |

The types match Conventional Commit prefixes, except that `bug` matches `fix`, so an issue and its PR share one work-type label. With the YAML above, **bug** adds reproduction steps and actual behavior; **docs** adds the problem and audience; **feat** and **test** add the problem; **perf** adds the problem, the current measurement and the behavior to preserve; **refactor**, **build**, **ci** and **chore** add the problem and the behavior to preserve. To require more detail for bug fixes, change `contracts.issues.types.bug`. To change whether bug fixes may start automatically, change `delegation.types` instead. A new tag needs no policy change; a [new work type](../docs/intent-to-acceptance.md#issue-work-types) requires framework support.

## How should branches, commits and PRs be written?

These settings give the coding agent instructions and tell the [PR metadata check](../docs/metadata.md) what to look for.

| Field | Allowed values | What it controls |
| --- | --- | --- |
| `conventions.branches.allowed-prefixes` | Nonempty list of distinct prefixes (1-32 characters; start with a lowercase letter, then lowercase letters, digits or `-`) | Branch names for **all** PR authors. Use `fix` or `copilot` without `/` in YAML to allow `fix/sort-order` or `copilot/document-controls`. A branch name never grants agent identity or authorizes work. |
| `conventions.commits.conventional` | `true` / `false` | Require implementation commit messages such as `fix: preserve sort order` when on. |
| `conventions.pull-requests.conventional-title` | `true` / `false` | Apply that naming convention to the PR **title**, independently of commit messages. |
| `conventions.pull-requests.require-linked-issue` | `true` / `false` | Check the implementation PR's closing link to its approved issue, e.g. `Closes #42`. The acceptance-evidence check also needs the issue to know its criteria. |
| `conventions.pull-requests.require-acceptance-evidence` | `true` / `false` | Check that the PR maps each criterion to evidence, e.g. `AC1: sort-order regression test passes`. A written claim is not independent proof; acceptance still verifies the outcome. |
| `conventions.pull-requests.require-review-guide` | `true` / `false` | Require a `Review guide` naming a changed path and explaining risk and a manual check. A clear summary suffices for one non-renamed app README or docs page within `preferred-lines`. |

## What happens during verification?

| Field | Allowed values | What changes |
| --- | --- | --- |
| `quality.coverage-threshold` | Integer `1`-`100` (percent) | Test coverage target, currently `80`. Raising it tightens the threshold for runners that enforce it; it does not add coverage support to a runner. |
| `quality.max-complexity` | Integer `1`-`100` | Limit on decision paths through a JavaScript function, currently `12`. Lint flags new or worsened violations, not unchanged older ones. |
| `quality.max-depth` | Integer `1`-`50` | Limit on nested JavaScript blocks, currently `4`. Lower it to flag deeply nested new or worsened code sooner. |
| `reviewability.preferred-lines` | Integer `1`-`100000` | Target review size, currently `200`. Exceeding it **alone** does not block a PR; it also sets the ceiling for the single-doc review-guide exception. |
| `reviewability.justification-above` | Integer `1`-`100000` | Above this size, split the PR or explain under `Size justification` why it must ship together. With `400`, the requirement starts at **401**, not 400. |
| `reviewability.approval-above` | Integer `1`-`100000` | Above this size (`800` today), justification alone is not enough. Split the PR or obtain an independent write-level human exception on the current commit. |
| `remediation.enabled` | `true` / `false` | Allow eligible automated repairs. Set `false` to leave fixes to people; failed checks still fail. |
| `remediation.max-attempts` | Integer `1`-`10` | With `3`, each eligible fixer can run once plus up to two follow-ups per PR branch. One run can address multiple findings; pushing another commit does not reset the count. Review and acceptance fixes remain capped at one round each. Use `enabled: false`, not `0`, to turn repairs off. |

PR size counts handwritten **additions plus deletions**, including tests and docs, excluding recognized generated files. The thresholds must increase strictly: `preferred-lines` < `justification-above` < `approval-above`. See [size exceptions](../docs/metadata.md#reviewability) and [repair budgets](../docs/remediation-chaining.md).

For approved implementation work, engineering checks come first, then Copilot review, independent verification against the issue, and final security checks on the accepted commit. A repair that changes the code needs fresh evidence. Repair only the agreed scope; report unrelated findings separately. Passing labels summarize results for developers; they do not authorize a merge. **Human merge approval and GitHub rulesets are separate from this policy.**

## How to change policy

1. **Edit a supported value in the YAML above.** For example, set `factory.autonomy` to `assisted` to keep triage but require human authorization for every implementation. Leave the [schema](factory.schema.json) alone. For a new key or unsupported value, deploy compatible schema and workflow support **before** activating it in policy.
2. **Run `npm run factory:check` from the repository root.** It checks allowed fields, types and combinations; it does not run application tests, apply labels or change GitHub settings. Unknown keys and invalid values stop validation rather than being ignored.
3. **Submit the policy change separately from app code.** The trusted default-branch validator checks the proposed policy; an independent reviewer with write access must approve the current commit. Workflows use the new policy after it lands on the default branch. Changed settings invalidate previous policy-bound approvals and checks: reapprove active contracts and recheck PRs. Editing just this explanation leaves the policy fingerprint unchanged.

See [setup, assignment and recovery](../docs/intent-to-acceptance.md) for operational steps.
