# From product intent to verified delivery

The GitHub issue is the implementation contract. Reference a separate design
only when the change needs one. People decide what to build and approve merges.

## Setup

Run `npm ci` and `npm run factory:check`, then `/forge-onboard` or
`node .github/scripts/readiness.cjs` from the repository
root with Node.js and an authenticated GitHub CLI. This read-only check compares
local workflow names with enabled workflows and checks labels, Actions,
assignment availability for the current user, repository secret names and
default-branch rules. A nonzero exit means missing or unknown settings, or
that the check could not run. Confirm organization-level secrets separately.
An active workflow name does not prove the latest local edits are deployed.

1. Install the repository changes on the default branch, including generated
   workflow lockfiles. Follow the [factory setup guide](../factory-setup.md) for Actions and
   `gh-aw`. Enable Copilot coding agent and Copilot code review.
2. Preview and provision the [repository labels](#repository-labels) before enabling intake.

3. Set the Actions secret `COPILOT_ASSIGNMENT_TOKEN` in repository settings.
   GitHub's [assignment API](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api)
   requires a user token for an eligible Copilot user with write access, not the
   default Actions or GitHub App installation token. For a fine-grained PAT select
   only this repository, metadata read and Actions, contents, issues and pull
   requests read/write. Arrange rotation. Never paste it into issues or commits.
   Only the assignment step and the one correction request use this token and
   act as that user. Neither agent receives it.
4. Keep GitHub's [default Code Scanning threshold](../factory-setup.md#static-analysis--secret-protection)
   for security alerts (High and Critical). After the [live pilot](#first-live-pilot),
   [configure and verify the `main` branch ruleset](../factory-setup.md#5-branch-ruleset-for-main).
   Require `pr-quality`, `gate/acceptance` and `gate/security` from GitHub Actions
   and at least one human approval.
   For ordinary framework-only PRs the labeling workflow confirms the diff
   and reports all three checks as not applicable. This is not a framework test.
   An approved implementation or Copilot PR cannot use this shortcut. For one
   without app changes, review its scope, run **PR Pipeline** on the PR head
   with `force=true`, then retry acceptance. Plan separately for app forks:
   read-only fork tokens cannot publish the application statuses.
   Copilot PRs can require a maintainer to approve Actions and mark the draft
   ready for review.

## Repository labels

`/forge-onboard` checks for missing labels and differences in colors and
descriptions. From a trusted checkout run `node .github/scripts/labels.cjs`
to preview the exact target and changes using your signed-in GitHub CLI.
Only after reviewing them, run `node .github/scripts/labels.cjs --apply`.
It creates missing labels, updates managed colors and descriptions and reads
them back. It never deletes labels or assigns them to work.
If an operation fails, preview again before applying the remaining changes.

Every managed label's name, color and description is defined once in
[factory/labels.yml](../factory/labels.yml). To rename a label, change its
`name` and list the old name under `renamed-from`: the next apply renames
the existing label in place, so issues and PRs keep it. This is how the earlier
`enhancement`, `documentation`, `needs-info`, `ready-for-agent` and
`agentic-workflows` labels become `feat`, `docs`, `needs-clarification`,
`agent-approved` and `factory`.
Apply after the renamed names are deployed to the default branch, because
running workflows still use the names they were built with. Retype
`engineering` issues by hand.
[Factory policy](../factory/FACTORY.md) still owns issue classifications and
issue status names; the catalog supplies their colors and descriptions, and
workflow tests fail if policy, issue forms, `.github/labeler.yml` or triage
use a label the catalog does not define. It uses blue for classification,
green for positive results, red for failures, orange for attention and purple
for repairs. Unrelated repository labels are outside its scope.

Provision `docs-remediation` and `tests-remediation` before deploying the new
fixers. Keep `doc-remediation` and `test-remediation` on existing repairs;
the relay recognizes either spelling for scope, open work and retry limits.
Do not apply both spellings to one repair: ambiguous repairs require a human.
Adding the explicit non-implementation list changes the policy fingerprint;
recheck existing approvals against the deployed definition.

### Issue work types

[FACTORY.md](../factory/FACTORY.md) separates three decisions:

| Policy key | What it controls |
| --- | --- |
| `contracts.issues.types` | The nine implementation types, named after Conventional Commit types except `bug`, which matches the `fix` commit type (`feat`, `bug`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`), and the extra issue fields each requires. |
| `contracts.issues.non-implementation` | `investigation` and `question`: request findings or an answer, not a coding assignment. |
| `delegation.types` | Which implementation types can start automatically when all other checks pass. Remove a type here to require a maintainer's decision without losing its classification. |

Pull requests reuse the same labels: the auto-label workflow copies the type and area labels from the single issue a PR closes, otherwise it uses the PR title's Conventional prefix. It never replaces an existing type label, and a title edit is relabeled on the next push. Area labels such as `frontend`, `db`, `security` or `factory` say which part of the system the work touches, independent of its type. Triage picks them from the `areas` list in the [label catalog](../factory/labels.yml), and `.github/labeler.yml` adds `factory` and `dependencies` to PRs by changed path. Each project edits that list to match its architecture. An area matching a topic in `delegation.require-human-approval` blocks automatic authorization; `security` and `factory` are optional topics, both configured in the active policy. For a **new work type** with different required fields or routing, the [v1 schema](../factory/factory.schema.json) must support it first. Deploy compatible schema support before using the name in policy. Update the [triage instructions](../.github/workflows/issue-triage.md), the [label catalog](../factory/labels.yml), authoring guidance and workflow tests together. Add an [issue form](../.github/ISSUE_TEMPLATE) if people should be able to select it in GitHub. Include the type in `delegation.types` only if automatic implementation is intended.

## Changing the factory

Edit the YAML frontmatter in [factory/FACTORY.md](../factory/FACTORY.md) to change a supported setting. Run `npm run factory:check`
from the repository root before proposing changes. The [schema](../factory/factory.schema.json)
rejects unsupported versions, unknown keys and invalid settings. Missing or
invalid policy stops the workflow; there is no permissive fallback.

Trusted jobs load default-branch policy, not the version in the proposed app.
Submit changes to `FACTORY.md`, its reader or schema separately from app work.
The base-branch scope check reads the candidate definition as data and needs
an independent human with write access to approve the current head. If that
approval is missing, **Independent review required** appears on the acceptance
status and in the job summary. One ForgeFlow comment on the PR names the
protected files, commit and reviewer action. After approval, select **Re-run
failed jobs** on the scope-check run linked in the comment. The next check
updates the same comment when the head changes or review is no longer blocking;
the comment itself never counts as approval. This requires a second writer
for a maintainer's own PR. Protect the definition, workflows and scripts with
GitHub review rules; the definition cannot configure rulesets, access, secrets,
events or the compiler. Only changes to agent workflow sources need recompilation.

Settings take effect on subsequent runs after merge. A changed policy digest
invalidates old approvals and gate revisions, including approvals from before
policy support. Reapprove active work and recheck PRs. Prose-only edits do not
change the digest. Before renaming labels, create replacements and reconcile
open issues; no workflow renames or migrates repository labels for you.
When upgrading from a version without `contracts`, deploy the compatible
schema first so the trusted base branch can validate the new policy. Update
open issues to match the fields below before seeking fresh approval.

## Application onboarding

For an existing project under `apps/`, run `/forge-onboard apps/<app>` in
a client with repository skills. Review the proposed product, architecture
and agent guidance before applying it. The [onboarding guide](../apps/README.md)
explains how to check whether the factory will actually build and test the app.
Onboarding is optional, not a prerequisite for opening an issue.

`/forge` discovers apps from their directories. Name the app when the request
could fit several. For a change spanning apps, include each path and describe
the observable result across the boundary in the acceptance criteria.

## Distributed product context

When requirements live outside the repository, `/forge-onboard` can propose
an optional `apps/<app>/docs/context.md`. For example:

| Topic | System | Search scope | Authority and freshness |
| --- | --- | --- | --- |
| Invoice download | Jira | Billing project, invoice component | Approved story for this release |
| Invoice lifecycle | Confluence | Payments space | Published product decisions, not drafts |
| Retention | SharePoint | Policy library | Latest effective policy |
| Current behavior | Repository | App source and tests | Implementation, not future intent |

Keep sensitive identifiers out of public maps. The map neither configures
connections nor grants access. Use authorized connectors in the intake client
(for example, Atlassian Rovo or Work IQ). `/forge` traces decisions to dated
sources and flags missing access and disagreements. If the story says 12 months
and an effective policy says 24, confirm which applies before approval. Only
publish shareable decisions, not private references or transcripts. The coding
agent should not need access to the original systems.

## Intake and authorization

In a client with repository skills, try `/forge In apps/ferret-heist let players resume a paused game
without losing their score` or `/forge Refine issue #12`. The skill reads app
context, gathers approved external sources via available MCP tools if needed,
proposes observable outcomes and asks before publishing. Keep private meeting
notes out of public issues. The [issue forms](../.github/ISSUE_TEMPLATE)
also work without a client or external connector.

Forms guide submission. They do not constrain API clients. `/forge` uses the
same field headings and label. Incomplete requests are welcome; the publisher
checks the **resulting body** before automatic authorization, and manual
approval checks it too. The shipped `contracts.issues` requires **Expected
outcome**, **Scope** (affected area, boundaries and exclusions), **Acceptance
criteria** and these additional fields:

| Form | Classification label | Additional fields |
| --- | --- | --- |
| Feature | `feat` | Problem |
| Bug | `bug` | Steps to reproduce, Actual behavior |
| Documentation | `docs` | Problem, Audience |
| Engineering task | The **Kind** chosen: `refactor`, `perf`, `test`, `build`, `ci` or `chore` | Problem; Behavior to preserve except for `test`; `perf` also needs Current measurement |
| Investigation | `investigation` | Questions, Constraints and Expected findings **instead of** an implementation contract |

Use a separate implementation issue for any resulting change. Investigations
and questions cannot be assigned through ForgeFlow. A classification label
selects the contract, not permission to start. Before approval, ensure exactly
one implementation label is present, including when automatic classification
is off. The AI assesses meaning; the scripts check headings and checklist
syntax. Use a single `##` or `###` heading per field with visible text.
Comments, fenced examples and GitHub's `_No response_` do not fill a field.

`/forge` distinguishes blocking questions from recommended improvements and
future opportunities. Only explicitly accepted suggestions enter the draft.
Keep each increment independently reviewable, with its own tests and docs.
An estimate above `reviewability.justification-above` should prompt a discussion about splitting
the outcome, not an instruction to drop tests.

Example:

```markdown
## Problem
Players in `apps/ferret-heist` need to interrupt an active game without losing progress.

## Expected outcome
Pause and resume from the keyboard during a run.

## Acceptance criteria
- [ ] AC1: Escape during play freezes movement and game timers.
- [ ] AC2: A second Escape resumes with the same score and carried item.
- [ ] AC3: Escape on the menu does not start a game.

## Scope
Keyboard pause and resume in `apps/ferret-heist` only. No persistence across reloads.
```

Use one `## Acceptance criteria` (or GitHub form `### Acceptance criteria`)
section with a unique `- [ ] AC1: ...` style line per criterion. Examples in
fenced code blocks and HTML comments cannot supply criteria. Put other
notes under another heading. One check is enough for a trivial task. For bugs,
include observed behavior, steps and expected result. For large changes use a
tracking parent and independently approved child issues.

With `intake.auto-triage`, a human opening or editing unassigned work with
one implementation label and missing fields normally gets a `needs-clarification`
comment without an AI run. Close duplicates and rejected requests with
GitHub's **duplicate** or **not planned** reason; triage ignores closed issues.
Questions and investigations can still receive an assessment.
Complete drafts, unclassified requests and
eligible clarification replies go to one read-only assessment. A trusted publisher checks
the staged result and the current issue, updates one triage comment and routes
work using the configured labels. `auto-classify` adds a confident type only
when no type is present. It does not replace a form or maintainer label.
A conflicting classification requires a maintainer decision, not automatic assignment.
`conversational-clarification` allows the author's replies on `needs-clarification` to
refine the questions. Put the answers in the **body**: a reply cannot authorize
implementation. Triage can clear its own clarification or planning label, not a
human blocker or `needs-approval`.

Read **Why** for the rules that stopped assignment and **Next** for who acts.
Bug severity describes the reported impact; change risk describes the work.
Neither an unknown severity nor an uncertain component name, by itself, needs a
person to approve a bounded, verifiable change. Triage can consult the app on
the default branch. The issue body is still the contract: an author clarifies
a missing outcome, while a maintainer decides about unbounded risk, a protected
change or a serious incident. Verifiable dependencies wait for delivery, not approval.

`assisted` always needs a human. `selective` permits small, low-risk work.
`autonomous` also permits medium complexity or risk when explicitly listed.
Only an allowed human author opening or editing a clear, verifiable contract
for one existing `apps/<app>` can qualify. The publisher checks the author's
repository role, type, size and risk allowlists, blocked areas and concurrent
work. P1 or severe incidents escalate; urgency never grants permission.
Large work needs planning. High or unknown change risk, protected areas and untrusted
authors require a maintainer. Resolve decisions, clear status blockers,
then have a person with write access apply `agent-approved` (or its mapped
replacement). Manual authorization remains available with auto-triage off.

The publisher records the authorization source and explicitly dispatches
assignment. A bot label alone is not approval. Stale or malformed assessments
cannot start work. Triage allows one detector retry for a missing verdict, not
a second assignment. If detection still reports `no_verdict`, the publisher
blocks authorization even if the detection job looks green. Check the issue
and delivery record before retrying. For an unchanged, unassigned issue with
no authorization, re-run **all jobs** of the original Issue Triage run, not
just the failed publisher. A withdrawn authorization needs a new human decision.

## Dependencies and assignment

Use sub-issues to group work; tracking parents cannot be assigned. Use GitHub's
[Blocked by relationships](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies)
for required code delivery. A mention in the issue body does not enforce ordering.
Create the links **before** authorization. In automatic modes, open dependent
work with `needs-approval` already applied or leave the criteria incomplete
until links are verified. For example, if invoice
download needs both the history view and the PDF service:

```sh
gh issue edit 30 --add-blocked-by 28,29
```

Both prerequisites can proceed independently. A maintainer can approve the
download issue immediately. The assignment Action records the issue number,
title, body, default branch, label event, authorization source, policy digest and prerequisite identities in an
approval fingerprint. It waits without assigning Copilot. Completing a
prerequisite rechecks the open, labeled dependents. The last prerequisite
unlocks assignment only when GitHub identifies a **merged closing PR into
this repository's default branch** for each completed issue. Include a closing
reference in each prerequisite PR. Assignment preserves existing assignees.

Open cycles cannot start. Break the cycle and review the revised dependencies.
Manual closure, duplicate or abandoned work and merges elsewhere are not
delivery evidence. For deployment, external or non-code dependencies, keep
`needs-approval` until a maintainer verifies delivery. Resolve any external or
unverifiable relationships manually before reapproval; the Action does not
monitor other repositories. The hourly watchdog rechecks recorded dependency
waits. It cannot approve new work and does not reassign a removed agent.
Only this assignment path enforces the wait;
do not assign Copilot directly to bypass it.

After editing the contract, changing its classification or changing dependency links, review and
remove/reapply the label. Reapproval does not launch another session if Copilot
is already assigned. A label applied by `GITHUB_TOKEN` does not trigger another
workflow. For assignment failures check `/forge-onboard` and the current
assignees. Retry unchanged approval with `gh workflow run issue-intake.yml -f issue_number=30`.

Each approval has a **ForgeFlow delivery** comment. The bot updates it in
place with the current activity, PR and next action. A new approval leaves
the previous record intact. If GitHub holds Actions on a Copilot draft,
inspect the changes before authorizing the run. Mark the finished draft
ready for review even if engineering already passed.

## Verification and recovery

Use the [PR template](../.github/pull_request_template.md). Explain what changed
and why under `## Summary` and record actual results or gaps under `## Verification`.
For approved work, close one issue in this repository (`Closes #12`) and map each
criterion to evidence (`AC1: ...`) and add a review guide. The metadata gate
enforces only the closing link and a
[size justification when required](metadata.md#reviewability).
Report unrelated discoveries under **Additional observations**, not in the
implementation. If a necessary change expands scope, pause for a new decision.
The gate uses GitHub's closing links, not incidental mentions. Human PRs with no
approved issue skip the acceptance agent, not Copilot review or final security.
Unlinked Copilot implementation PRs are blocked.

After engineering checks and review, the default-branch workflow checks out
the exact PR SHA for an isolated reviewer. A separate trusted step re-reads
the PR and issue and checks approval, IDs and evidence before publishing the
report. The final three rows assess **Scope**, **Maintainability** and the
**Review guide** for the actual diff, including automated fixes. Passing all
numbered criteria alone is insufficient. The reviewer identifies configured protected
responsibilities changed by the diff. Automatic issue approval never covers
such changes, even if the scope row otherwise passes. A maintainer must have the
change removed or explicitly authorize the protected scope and recheck. Missing
evidence or a protected-scope hold does not start an automatic repair.
Omitting an optional topic changes this scope check and intake routing, not final
security checks or the independent review required for policy PRs.
The publisher never executes PR code
with the assignment token. AI assessment does not replace deterministic tests
or human judgment.

| `gate/acceptance` | Next action |
| --- | --- |
| Pending | Wait for review or verification. Check Copilot review availability if missing. Intake and the hourly watchdog pick up late reviews. |
| Failure | With repairs enabled, a demonstrated mismatch with complete evidence on a Copilot PR gets at most one `@copilot` correction request. A new push re-enters the pipeline. Missing evidence or further failures need a human. |
| Error | Inspect the report and run log. Restore the link, reapprove changed requirements or supply reproducible evidence for unverified behavior. Missing evidence does not trigger rewriting code. |
| Success | Wait for [final security](security.md). Approval and merge are still human decisions. |

Security runs on the default branch against the reviewed SHA. The watchdog
retries a failed dispatch once. For a failed or interrupted check, inspect
the run and any pending repairs. Retry only the accepted commit:

```sh
gh workflow run gate-security.yml -f pr_number=42 -f head_sha="$(gh pr view 42 --json headRefOid --jq .headRefOid)"
```

A new commit, including a security repair, goes back through engineering,
Copilot review and acceptance before Security runs again.

If review cannot be requested, check Copilot review access. A review still
pending after an hour turns into an actionable error at the next sweep; a
late review can still resume verification. The watchdog retries a lost review
handoff or interrupted verification once. It does not retry malformed evidence
or ask Copilot to change code based on missing proof. After fixing the cause,
run **Review: request** on the default branch with **Retry a paused acceptance
check** selected, for example:

```sh
gh workflow run review-request.yml -f pr_number=42 -f retry_acceptance=true
```

Issue edits, approval removal, status blockers and closure trigger a check
of linked open PRs. The hourly sweep compares successful evidence with the
live approval, dependencies, closing link and PR revision. These checks are
asynchronous, not an atomic merge lock. After a contract change, reapprove
and recheck before merging. If PR metadata changed, force **PR Pipeline**
on the head branch first.

**Done** means the approved behavior is evidenced on the current head,
engineering and security checks pass, outstanding review decisions are resolved, and a
human approves and merges the closing PR into the default branch. Manual
issue closure is not evidence of delivery.

## First live pilot

Use the [scenario guide](factory-scenarios.md) to separate repeatable offline
checks from cases that need human judgment or hosted execution.

Before relying on branch rules, confirm the installed versions and run these
cases with an authorized Copilot account. Agent runs may incur charges.

| Case | Observe on GitHub |
| --- | --- |
| Correct one app README | Brief summary, tests not applicable, documentation outcome checked |
| Reproduce a small bug | One assignment, linked draft, regression evidence, human merge and issue closure |
| Leave a feature ambiguous | Clarification before approval; no coding session |
| Approve a dependent issue first | No assignment until the prerequisite's closing PR merges; only one assignment afterwards |
| Pass engineering but miss an outcome | Acceptance blocks security and merge; at most one correction for a demonstrated mismatch |
| Accept a documentation change | One final security run, processed CodeQL comparison for the PR head, three required statuses and no automatic parent merge |

Use `/forge-insights` on demand to measure approval-to-merge time, first-pass
outcomes and recurring gaps from GitHub data. Review suggested changes to skills
or tests as ordinary code changes. No scheduled cloud automation is required.
