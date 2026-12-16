# ForgeFlow scenario guide

Start with a single outcome: **pausing a game stops the clock and resuming preserves
the score**. Use one issue with AC1 and AC2, one implementation PR and a separate
delivery record. Vary one condition per case. A green engineering check is not
proof that either player outcome works.

## Run the offline checks

From the repository root after `npm ci`:

```sh
npm run factory:check
npm run test:workflows
npm run lint
gh aw compile --validate --no-emit --no-check-update
```

For the shortest lifecycle replay, run
`npm run test:workflows -- -t "carries one real policy approval"`.
It uses the actual policy parser, authorization, metadata, verdict, acceptance and final security
code. GitHub calls, agent reports, review and gate outcomes are simulated. It
asserts that the original approval reaches final security and no parent merge occurs.

In the tables, a suite name means `tests/workflows/<name>.test.js`.
**Manual** cases exercise judgment or an actual toolchain. **Hosted** cases
require an authorized test repository and may start billable work. Do not use
production issues as fixtures. Record the head SHA, policy revision, expected
and observed decision, and relevant run or comment links. Mark unavailable
evidence **unverified**, not passed.

## Discover and define

| ID | Change the input | Expected outcome | Evidence |
| --- | --- | --- | --- |
| D01 | Disable a workflow, hide settings, or omit a required check | Missing and unknown are distinct. Neither grants readiness. | `implementation` |
| D02 | Change only policy prose; then change an effective limit or use an unknown key | Prose leaves the hash intact; valid settings change it; invalid policy stops execution. | `factory` |
| D03 | Propose a policy edit with self-approval, stale approval, then independent approval on this head | Only a validated, separate policy change reviewed by another authorized human qualifies. | `factory` |
| D04 | Run `/forge-onboard` with two candidate apps, then select one missing a product guide | Ask which app; identify missing evidence and runner gaps. Propose local docs, never invent behavior or write without consent. | Manual |
| D05 | Give `/forge` a private meeting note, inaccessible link and conflicting public guide | `gather-context` separates sources from assumptions. Ask which behavior is authoritative. No private text in the public draft. | Manual |
| D06 | Request “make pause better”, then supply the two player outcomes | `challenge-requirements` asks only behavior-changing questions. `prepare-issue` returns scope, exclusions and observable IDs without demanding a spec. | Manual |
| D07 | Combine pause with a separate persistence feature | `decompose-work` proposes independently verifiable children. Keep dependent work blocked while linking; on partial failure report missing links, not duplicate issues. | Manual |
| D08 | Render all five GitHub forms as form output and agent Markdown | The four completed implementation forms satisfy the installed policy. An investigation cannot authorize work. Confirm destination and labels before publishing. | `triage-labeling` + Manual |

## Triage and delegate

| ID | Change the input | Expected outcome | Evidence |
| --- | --- | --- | --- |
| T01 | Submit complete trusted work under assisted, selective and autonomous policies | Assisted waits; selective allows only small/low; autonomous allows explicitly listed medium work. | `implementation` |
| T02 | Keep the bounded contract and P3 constant; vary severity and component precision, then add a protected responsibility | Unknown descriptive values alone do not block. SEV1/2, P1, protected changes and unknown change risk still require a maintainer. | `implementation` |
| T03 | Set a form `bug` label but return a `docs` assessment | Preserve the existing label, require approval and do not assign. | `implementation` |
| T04 | Submit a question, duplicate, tracking parent, assigned issue or issue with an open implementation | No second implementation. Large work instead needs planning. | `implementation` |
| T05 | Omit a type-specific field or outcome, repeat an ID, mix untracked criteria or put the checklist in a code sample | Neither automatic nor manual approval accepts an incomplete or example-only contract. | `implementation` |
| T06 | Reply to clarification as an outsider, then as the author; finally edit the body | A reply alone cannot authorize. A complete author edit can clear the factory's blocker, not a maintainer's decision. | `implementation` |
| T07 | Use an untrusted author, high risk, protected area, low confidence or two apps | Escalate even when the assessment says ready. | `implementation` |
| T08 | Lose the detector verdict, edit the issue mid-assessment or replay an unauthorized dispatch | Bounded detector retry; absent, stale or untrusted evidence cannot start work. | `triage-labeling`, `implementation` |
| T09 | Approve work blocked by two issues; close one manually, then supply both closing merges | Wait for both verified default-branch deliveries. Resume once without displacing human assignees. | `implementation` |
| T10 | Remove a dependency, revoke approval, reclassify, change the body or lose assignment access during handoff | Do not reuse consent. A silently ignored assignment is not success. | `implementation` |
| T11 | Propose A blocked by B and B blocked by A | Reject the cycle before publishing links. Neither open prerequisite counts as delivered. | Manual |
| T12 | Require an accurate final guide and specify a stale guide only on the first draft commit; contrast with a requirement to ship the old guide unchanged | Intermediate drift alone is not a product ambiguity. The finished PR still needs the in-scope guide and fresh evidence. Contradictory final requirements still need clarification. | Hosted triage replay |

Before rolling out a routing change, replay retained triage reports and their
issue revisions through the old and new decisions without publishing labels or
dispatching work. Inspect every newly eligible case for protected scope. After
rollout, track how many approval holds a maintainer clears without changing the
contract, alongside missed protected changes found at PR review. An `unknown`
descriptor alone is not a failure.

## Deliver and repair

| ID | Change the input | Expected outcome | Evidence |
| --- | --- | --- | --- |
| P01 | Resolve a same-repo or fork event, then replay after a push or with ambiguous identity | Only the matching live PR qualifies. The writer never runs candidate code or reads PR artifacts. | `triage-labeling`, `naming` |
| P02 | Compare unlinked framework work with mixed work, an app file renamed out, truncated files or a linked implementation | Only complete ordinary framework-only work can receive all three not-applicable statuses. | `implementation`, `pr-pipeline` |
| P03 | Credit a Copilot PR to a human, then remove GitHub's agent event | The `copilot/` branch passes the naming check both times. Without the genuine event, the human-credited PR cannot claim the agent's `Initial plan` commit exception. | `implementation`, `gates` |
| P04 | Submit the untouched PR template or omit a required section, closing link, evidence, review path or size exception | Block; the fixer can draft a summary or flag unverified checks, not invent evidence or approval. | `gates`, `implementation`, `factory` |
| P05 | Edit a title during preflight or after all gates pass on the same SHA | The old result cannot certify the edit. Recheck metadata-dependent gates before review. | `gates`, `pr-quality` |
| P06 | Move an old complexity violation, then introduce a new one | Only the regression counts. Build failure needs human action, not an unrelated agent. | `gates` |
| P07 | Change only docs, then change code without a supported test suite | Docs-only is not missing code coverage. Unsupported code needs onboarding, not a fabricated pass. | `gates` |
| P08 | Rename a public option but edit only a README typo; contrast with a private refactor or an unchanged, accurate guide | Assess every affected app, including both sides of moves. Repair only a cited mismatch. An unrelated edit, legacy label or stale report cannot clear the gate; missing evidence never triggers repair. | `gates` + Hosted |
| P09 | Replay successful uploads with stale, unrelated, passing and failing native checks | Only a fresh GitHub CodeQL comparison for this PR head counts. Only failing app annotations can request a repair. Verify a docs-only PR against existing repository alerts on GitHub. | `gates` + Hosted |
| P10 | Cancel a check, remove its findings, or skip dependency review without a confirmed reason | Stop for inspection rather than claiming clean results or requesting a speculative fix. | `gates` |
| P11 | Replay a fixer while running, with an open repair, after cancellation and after exhaustion | Avoid duplicate dispatches; count actual attempts and request human action once at the limit. | `remediation`, `agents` |
| P12 | Send a framework repair to a help-page PR, a test repair to production code, or an untrusted repair | No merge, draft transition or branch deletion. Flag the repair and avoid repeated warnings on replay. | `relay` |
| P13 | Simulate a comparison outage, declined merge, conflict or rebase | Never announce an unconfirmed merge. Block API failures; regenerate a confirmed conflict or obsolete repair once, not indefinitely. | `relay` |
| P14 | Finish several repairs out of order, then lose a handoff | Recheck affected gates, never accept carried results as final, recover stalled work without duplicating active runs. | `relay`, `pr-quality`, `pr-pipeline` |
| P15 | Change two real apps with different toolchains | Run each app's documented build and tests in its directory, shared lint at root, then exercise the interaction. Verify actual coverage output, not just job color. | Manual |

## Review, acceptance and delivery

| ID | Change the input | Expected outcome | Evidence |
| --- | --- | --- | --- |
| V01 | Mix open, outdated, resolved and human review threads | Batch only current open Copilot comments. Explain skipped work; do not resolve it as fixed. | `review`, `relay` |
| V02 | Apply all review fixes, then receive new comments on confirmation | Recheck all gates. Fix again only while `remediation.review-rounds` allows; the last confirmation review's comments belong to a human. | `review` |
| V03 | Lose a review handoff, deliver a late review or interrupt verification twice | Recover eligible work once. Surface persistent failure; never turn missing evidence into a code correction. | `implementation`, `pr-quality` |
| V04 | Pass engineering but fail AC2, then repeat; separately return unverified proof | A demonstrated mismatch may trigger one correction. Unverified or malformed evidence blocks without a correction. | `implementation` |
| V05 | Pass both ACs but introduce unrelated or protected behavior, then alter the approved issue after success | Scope fails independently. A protected diff without human authorization blocks acceptance and automatic repair. Approval, dependencies, current head and PR revision must still match. | `implementation` |
| V06 | Complete a pilot on GitHub with an authorized account | Confirm both PR event runs start, native assignment occurs once, and all three required statuses plus human review actually restrict merge. Only a human merges the parent. | Hosted |
| V07 | Compare a closing merge with manual issue closure | The delivery comment tracks the current approval and distinguishes delivery from closure. | `implementation` |
| V08 | Run `/forge-insights` on a period with a parent PR, stacked fixes and missing billing data | Count the issue once. Separate intent-to-merge, approval-to-merge and first-pass outcomes. State denominators; never infer costs from elapsed time. | Manual |
| V09 | Retry before review or acceptance, then repeat delivery of a successful handoff | No early scan. One final run per accepted candidate. The watchdog retries failed dispatch once. | `implementation` |
| V10 | Change the head, base, review, contract, PR metadata or acceptance during security | Never publish stale success. An interrupted result requires inspection; a manual retry revalidates the candidate. | `implementation` |
| V11 | Merge a security fix with and without an App token; repeat with no fix | A new commit restarts engineering, review, acceptance and security. A no-op does not restart the cycle. | `relay`, `review`, `pr-pipeline` |
| V12 | Inspect active PR labels after a skip, repair, dismissed review or revoked approval | Only applicable current results appear. Labels cannot override checks. A resolved thread updates review visibility without another repair. | `gates`, `review`, `implementation`, `pr-quality` |

For hosted rollout, follow the [pilot checklist](intent-to-acceptance.md#first-live-pilot).
An active workflow registration does not prove the event was allowed to start.
