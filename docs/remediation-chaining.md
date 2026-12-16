# Remediation Chaining Without Personal Access Tokens

The whole PR lifecycle runs on the repository's default `GITHUB_TOKEN`. GitHub deliberately
does **not** start new workflow runs for events created with that token — labels, pushes,
pull requests, and even `workflow_run` completions of runs that were dispatched with it.
Only `workflow_dispatch` and `repository_dispatch` start runs. `pull_request` `opened`,
`synchronize` and `reopened` events create runs held in an **approval-required** state
([docs](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)),
which never execute on their own.

To keep those held runs out of the Actions list, `pr-pipeline.yml` only listens to PRs that
target `main` (stacked remediation PRs target the feature branch) and change files under `apps/`
(the labeling workflow handles framework-only check scope), and `relay.yml`
has no `pull_request` trigger at all. Every automated change reaches a feature branch the same way —
as a stacked PR that the relay squash-merges (the lint autofix included), so the relay merge is the
only bot push. It can use a GitHub App token instead, so its `synchronize` run is the re-check and
no held run is left behind — see
[GitHub App for bot pushes](#recommended-github-app-for-bot-pushes).

The framework therefore chains every hop explicitly with `workflow_dispatch`:

```mermaid
flowchart LR
    PR[pull_request event\nopened / synchronize] --> Pipeline[pr-pipeline.yml\ncontext → autofix → 5 engineering gates → verdict]
    Pipeline -->|autofix changed files:\nstacked PR lint-remediation\ngates wait for the merge| Relay
    Pipeline -->|gate fails| Helper[.github/scripts/remediation.cjs\nlabel + dispatchRemediation]
    Pipeline -->|each gate| Gates[(gate/* commit statuses\n+ *-passed labels)]
    Gates -->|verdict| Status[(pr-quality commit status\non the head SHA)]
    Helper -->|workflow_dispatch\nref = PR head branch\ninputs: pr_number, findings| Agent[gh-aw agent\n*.lock.yml]
    Agent -->|safe outputs:\nstacked PR / metadata / comment| Branch[(PR head branch)]
    Agent -->|conclusion job: hand-off step\nalways, with agent_result\nref = default branch| Relay[relay.yml\nremediation relay]
    Relay -->|squash-merge stacked PRs\naudit comment| Branch
    Relay -->|workflow_dispatch\nrepaired gate only\nwhile other repairs run| Gate[gate workflow\nstandalone re-check]
    Relay -->|last repair, review or security fix| Pipeline
    Gate -->|gate status + verdict| Status
    Status -->|all green, some carried over:\none final full run| Pipeline
    Status -->|green| Review[Copilot review] --> Acceptance[gate/acceptance]
    Acceptance -->|passed or not applicable| Security[gate/security]
    Security -->|repairable failure| Helper
    Security -->|green| Human([Human approval and merge])
```

## Check → Repair → Re-check one gate → Final check → Review & merge

1. **Check** — `pr-pipeline.yml` runs once per PR *revision*: the head SHA plus a hash of the PR
   branch, title and body. An **autofix** job first applies
   `eslint --fix` and `prettier --write` to the changed files, so formatting never needs an agent.
   Like every automated change, the fix does not land on the feature branch directly: it is
   committed to `lint-autofix/pr-<number>`, opened as a stacked PR (`lint-remediation`) and handed
   to the relay (source `Lint auto-fix (run <id>)`), which squash-merges it. No gate ran on the
   unfixed commit, so the merged commit gets the full check (started natively by the
   [GitHub App](#recommended-github-app-for-bot-pushes) merge, or by the relay re-checking every
   gate without it). When there is nothing to fix, five engineering gates
   — Metadata, Lint, Build, Tests, Docs — run **in parallel**.
   Each gate records its result as a `gate/<id>` commit status on the head SHA
   (mirrored by [PR result labels](how-it-works.md#what-to-review)), and the verdict job derives `pr-quality` from them. A
   revision that already has a final verdict is not checked again (re-check it with `-f force=true`
   or *Re-run all jobs*).
2. **Repair** — a failing gate labels the PR and dispatches its agent with the concrete findings,
   at most `remediation.max-attempts` times per agent and PR branch. Agents for
   different gates repair the PR at the same time.
3. **Re-check one gate** — every agent run hands off to the relay when it ends, whatever its
   result. When the agent applied a repair, the relay merges its stacked PRs and then
   re-checks **only the gate that agent repaired**: it marks `gate/<id>` pending on the new head
   commit and dispatches that gate's workflow (e.g. `gate-lint.yml`) on the branch. When the agent
   failed or changed nothing, the relay re-checks nothing and publishes the verdict straight away. The results of the
   other gates are carried over from the commit before the merge (status description
   `carried from <sha7>: …`); gates that have no result yet are re-checked too. The standalone gate
   records its result and calls `verdict.yml`:
   - a gate still checking → `pr-quality` stays **pending**;
   - a gate failed while another agent, stacked PR or relay is still working on the branch →
     **pending** ("Repairing: …");
   - a gate blocks progress and no repair is active → **failure**. The PR comment separates
     a failed check (correct the reported problem), an unverified result (inspect the run and
     retry that gate), and an earlier pass invalidated by PR details or policy changes
     (recheck without a code edit). A retry on the same revision updates the bot's comment.
   Agents never remove gate labels or set statuses: an agent reporting "fixed" is never a substitute
   for a passing gate.

   Re-checking one gate only pays off while other gates still fail or other repairs are in flight.
   When the **last** repair lands on top of gates that all passed — no agent still running and no
   stacked PR left to merge — the relay merge goes straight to the full check of step 4 instead of
   re-checking the repaired gate first and then every gate again. Review and security fixes
   always get the full check: five engineering gates in parallel and one verdict
   (`fullCheckAfterRepair`).
4. **Final check** — when every gate is green but some results were carried over from an earlier
   commit, the verdict dispatches **one** full pipeline run (`force=true`) on the final head, so the
   combined fixes are verified together (a lint fix could break a test). If that run passes,
   `pr-quality` turns green.
5. **Review and acceptance** — `pr-quality` starts [Copilot review](#copilot-review-comments).
   A current review is required even for an ordinary app PR with no approved issue.
   [Acceptance](intent-to-acceptance.md#verification-and-recovery) verifies approved work.
6. **Security and human merge** — On successful acceptance, `gate-security.yml` runs
   CodeQL and Dependency Review in parallel. The verdict is independent of `pr-quality`.
   A merged security repair starts over at engineering. A failed or no-change repair
   leaves security blocked without restarting review. Only a human merges the parent PR.

With four failing gates, the PR is checked once, repaired by four agents, re-checked gate by gate
(minutes each) while the others are still repairing, and confirmed by one final full run — instead
of one full pipeline per repair round.

## Building blocks

| Piece | Responsibility |
| :--- | :--- |
| `pr-pipeline.yml` | Runs on `pull_request` or `workflow_dispatch(pr_number, force)`. Resolves the PR and revision, skips duplicate work, proposes lint autofixes and publishes `pr-quality` from five parallel engineering gates. Bot pushes use the relay trailer to choose targeted or full checks. Human pushes cancel a running check; dispatched and Bot-sent runs queue behind it. |
| `gate-security.yml` | Runs on the default branch for an accepted SHA. Revalidates the candidate before work and publication. Never triggers the engineering verdict itself. |
| `.github/scripts/remediation.cjs` | Shared helper used by every gate: adds/removes labels and dispatches the matching agent on the PR head branch. It skips dispatch when the agent is already running, when an unmerged stacked remediation PR exists, or when the retry budget is exhausted (then it comments once asking for a human). |
| `.github/scripts/pr-quality.cjs` | Revision fingerprint and `pr-quality` status; `gate/<id>` statuses and `<id>-passed` labels (`recordGate`, `startGates`); `recheckGates` (re-check repaired gates, carry the others over); `fullCheckAfterRepair` (the last repair on passing gates, or a review fix, gets one full check instead); `evaluateVerdict` (pending / repairing / failure / final check / success); detection of remediation still in progress. |
| `verdict.yml` | Reusable verdict called by a gate re-checked alone (also `workflow_dispatch(pr_number)`). One verdict per PR at a time (`verdict-<PR>` concurrency group). Once an hour it runs as the watchdog for stalled `pr-quality` statuses. |
| Reusable gates | Called by the pipeline via `workflow_call` (`from_pipeline: true`, `head_sha`). Each also has a `workflow_dispatch` that takes only `pr_number`; head/base refs and head SHA are resolved from the PR, and the run fails if it was not dispatched on the PR head branch. Every gate ends with a *Record gate result* step, and when run alone, a `verdict` job. They do not declare workflow-level concurrency. Gates are the only writers of their labels and `gate/<id>` statuses. |
| gh-aw agents (`fix-*.md`) | Triggered only by `workflow_dispatch` with `pr_number` and `findings` inputs (the gate's concrete failure output — linter messages, failing tests and coverage, CodeQL rule/file/line). Safe outputs target the PR explicitly and cannot remove gate labels. They are declarative — a natural-language prompt plus gh-aw frontmatter (no `steps:`/`jobs:` scripts of their own) — and cannot dispatch workflows. Each imports `shared/remediation-handoff.md`, whose deterministic *Hand off to the remediation relay* step in the generated `conclusion` job (which runs after the agent and its safe outputs, whatever their result) dispatches the relay with `agent_result`: `success` when a repair was applied (stacked PR, PR metadata edit or decision label), `no-changes`, the agent job's result (`failure`, `cancelled`, `skipped`) or `safe-outputs-<result>`. |
| `relay.yml` | Verifies scope before marking eligible stacked drafts ready and squash-merging into the parent branch. Posts an audit comment and rechecks repaired gates, or all gates for a review fix or final check. With the GitHub App, the resulting pipeline reads the `Recheck-Gates` trailer. Otherwise the relay dispatches rechecks directly. See [Merge conflicts](#merge-conflicts) for regeneration rules. |
| `review-intake.yml` + `.github/scripts/review.cjs` | Runs when Copilot submits a review (`pull_request_review`, also `workflow_dispatch(pr_number)`). Hands every open Copilot comment to `fix-review-comments.lock.yml` in one dispatch — at most `remediation.review-rounds` times per PR, and only while `pr-quality` is green ([Copilot review comments](#copilot-review-comments)). |

## Gate → agent mapping

| Gate (`gate/<id>`) | Label | Agent | Fix delivery |
| :--- | :--- | :--- | :--- |
| Metadata (`gate/metadata`) | `metadata-failed` | None: link the approved issue, split the PR or obtain a size exception | — |
| Lint (`gate/lint`) | `lint-failed` | Pipeline autofix (before the gates), then `fix-lint.lock.yml` for what autofix cannot fix | Stacked PR (`lint-remediation`) |
| Tests & Coverage (`gate/tests`) | `tests-failed` | `fix-tests.lock.yml` | Stacked PR (`tests-remediation`) |
| Security — CodeQL (`gate/security`) | `codeql-alert` | `fix-codeql.lock.yml` | Stacked PR (`security-remediation`) |
| Security — Dependency Review (`gate/security`) | `dependency-alert` | `fix-dependencies.lock.yml` | Stacked PR (`security-remediation`) |
| Documentation Drift (`gate/docs`) | `docs-failed` | `fix-docs.lock.yml` | Stacked Markdown-only PR (`docs-remediation`) for a mismatch found by the read-only [Docs assessment](docs-drift.md) |
| — (Copilot code review, after engineering passed) | — | `fix-review-comments.lock.yml` | One stacked PR (`review-remediation`) for all comments; re-checks **every** gate |

The build gate (`gate/build`) has no agent: a broken build sets `build-failed` and fails
`pr-quality` once no other repair is in progress. The other gates still run, so their findings are
not hidden behind the build failure.

Applicable checks show `<id>-passed` or `<id>-failed` for the current revision,
never both. A pending, cancelled, errored, carried or non-applicable check has
neither label. A new pipeline clears previous results before autofix. A targeted
recheck clears affected and downstream results. GitHub retains past timeline events.
The labels are a convenience view; branch protection should require `pr-quality`,
`gate/acceptance` and `gate/security` on the exact commit. Fixers are dispatched
from the findings, never by adding a result label.

## Guard rails

- **Repair switch**: `remediation.enabled: false` in [FACTORY.md](../factory/FACTORY.md)
  prevents new automatic lint fixes, repair agent dispatches, review fixes and
  acceptance corrections. Checks and review continue. This does not cancel work
  already started or disable manual workflow dispatch. Acceptance corrections
  remain capped at one, even with a larger gate budget; review fixes are capped
  by `remediation.review-rounds`.
- **Retry budget**: [`remediation.max-attempts`](../factory/FACTORY.md#what-happens-during-verification)
  limits runs per fixer per PR branch, not per finding. With `3`, a fixer gets one initial run
  and up to two follow-ups if rechecks still find repairable issues. If a recheck needs the same
  fixer after its budget is spent, the gate stays failed and the PR gets one "manual intervention
  required" comment instead of another dispatch.
- **Serialized agents**: all agent jobs share the `gh-aw-copilot-remediation-agents` concurrency
  group (`queue: max`) and back off on HTTP 429, because parallel agents exhaust the Copilot
  inference rate limit. Gates find all failures at once and dispatch every agent immediately, but
  the agents themselves still run one after another; each relay re-checks its gate as soon as its
  agent finishes.
- **Configurable model**: agents use `engine.model: ${{ vars.GH_AW_AGENT_MODEL || 'gpt-4.1' }}`.
  The `auto` alias can resolve to models that reject the Copilot CLI's custom tools, and individual
  models can hit organization rate limits (`429`). Switch models by updating the repository variable;
  the list of available models is written to `sandbox/firewall/logs/api-proxy-logs/models.json`
  in every agent run's `agent` artifact.
- **Token-frugal agents**: each prompt tells the agent to read the PR diff once, starts from the
  gate findings, and scopes the files to read and the number of tool calls. Unscoped agents were observed
  spending 60+ requests (~1.7M input tokens) on a single documentation change, which exhausts organization rate limits.
- **Agents run on the PR head branch only**: an agent edits the branch it was dispatched on and
  opens its stacked PR against it, and the sandbox firewall blocks `git fetch` of other branches.
  A run dispatched on the default branch (e.g. a manual run left on `main` in the Actions UI) is
  skipped by the workflow-level `if:`; for any other branch, the prompt's *Before You Start* section
  has the agent confirm the PR is open and its head branch is checked out, and otherwise `noop`
  with re-dispatch advice.
- **Agent crashes and empty runs**: the relay hand-off does not depend on the model. The
  `conclusion` job, which gh-aw runs after the agent and its safe outputs whatever their result,
  always dispatches the relay (step *Hand off to the remediation relay*, imported from
  `shared/remediation-handoff.md`), so a run that crashes (HTTP 429, timeout, sandbox error),
  gives up or changes nothing still reaches it. With an `agent_result` other than `success` the
  relay re-checks nothing — the commit did not change, so a re-check would only spend another
  remediation attempt — and the still-failing gate fails `pr-quality` with the error comment and
  re-run command, or keeps it pending while other agents, stacked PRs or relays are still repairing
  the PR (the last of them publishes it). The step never fails the agent run. Re-run the pipeline
  with `gh workflow run pr-pipeline.yml --ref <branch> -f pr_number=<PR> -f force=true` once the
  cause is fixed. The watchdog remains a backstop for runs cancelled before their `conclusion` job.
- **Fail closed on agent errors**: a gate is only green when its own check passes on the commit
  being verified; agent success, a merged stacked PR or a carried-over result alone never make
  `pr-quality` green (carried results always trigger the final full run). Cancelled/skipped agent
  runs do not consume the retry budget.
- **Stale results**: `gate/<id>` statuses live on commits, so a new push starts from scratch. A
  gate result for a commit that is no longer the PR head never changes the `<id>-passed` labels.
  A pipeline run whose commit is no longer the PR head (e.g. a queued dispatch) checks nothing:
  it skips, and a dispatched run re-dispatches itself on the new head.
- **Title and body edits**: a verdict cannot reuse green Metadata and Docs results for
  a different branch, title or body. When those stale results are the only failures,
  the verdict re-checks them and stays pending instead of failing, so an agent's
  title or body edit after the gates ran is not reported as a failure.
- **Repair scope**: before marking a draft ready, the relay checks the live contract
  when applicable, the complete parent and repair file lists (both sides of renames),
  and the repair's author, repository and label. Only same-repository Actions repairs
  on files already changed under `apps/<app>/` qualify, with three wider roles
  that can also add files in an app with non-documentation changes: the docs fixer
  (Markdown only), the tests fixer (recognized test paths only) and the review fixer
  (any file, for example a stylesheet a review comment needs).
  A docs-only parent cannot acquire code changes. The merge pins the inspected
  repair SHA; independent acceptance still checks behavior and narrower issue constraints.
- **Blocked stacked PRs**: a stacked PR the relay cannot merge gets `remediation-blocked` and a
  comment; it no longer counts as a repair in progress, so `pr-quality` fails instead of waiting.
  Subsequent relays leave it alone. Review it and close out-of-scope repairs.
  A stacked PR that merely *conflicts* is regenerated once first — see
  [Merge conflicts](#merge-conflicts).
- **Watchdog**: `verdict.yml` also runs at the top of every hour (UTC). A PR whose `pr-quality` has
  been pending for `STALE_VERDICT_MINUTES` (repository variable, default `30`) with no pipeline or
  relay running — e.g. an agent run cancelled before its hand-off step could run — gets its stuck gates
  re-checked and a fresh verdict. Scheduled runs can be delayed or skipped by GitHub, so the
  watchdog is a backstop, not the primary failure path. Each successful sweep deletes all
  previously completed successful scheduled sweeps; the active sweep is eligible for deletion
  on the next run. Cleanup leaves non-successful runs, manual verdicts, and gate runs untouched.
- **Autofix**: only runs for same-repository PR branches (also for dispatched runs), never pushes
  to the feature branch (it force-pushes `lint-autofix/pr-<number>` and reuses that stacked PR if it
  is still open), skips a head that is an already merged auto-fix (`[pr-autofix]` in the squash
  title), and never fails the pipeline.
- **Concurrency**: `pr-pipeline.yml` declares `pipeline-<PR>` (human `pull_request` pushes cancel
  in-progress checks, dispatched and Bot-sent runs queue); verdict jobs share `verdict-<PR>` so
  gates finishing together publish one verdict at a time.
  Reusable workflows must not declare workflow-level concurrency: inside a reusable workflow
  `github.workflow` resolves to the *caller's* name, which deadlocks with the caller's group.

## Merge conflicts

Three kinds of conflicts can occur, and they are handled where they arise:

| Conflict | Typical cause | Handling |
| :--- | :--- | :--- |
| Stacked remediation PR ↔ feature branch | Agents run one after another, each from the commit it was dispatched on; an earlier fix (or an author push) changed the same lines | **Automatic, bounded**: the relay closes the stale fix and has it regenerated on the current head |
| Stacked remediation PR built before a rebase or force-push | The author rewrote the feature branch while a fix was open; the fix may still merge cleanly but would bring back commits the author removed | **Automatic, bounded**: handled exactly like a conflict |
| Feature PR ↔ `main` | `main` moved, or the author pushed a conflicting commit | **Human exception**: GitHub shows the conflict and blocks merging; the author resolves it and pushes |

### Stacked PR conflicts: regenerate, don't resolve

When the relay's squash-merge fails, it asks GitHub whether the stacked PR conflicts with the
parent branch (`mergeable`, polled while GitHub is still computing it). Other failures (permissions,
branch rules, API errors) are blocked as before. For a real conflict the relay:

1. labels the stacked PR `remediation-superseded`, closes it and deletes its branch;
2. comments on the parent PR and re-checks the stacked PR's gate on the current head commit (the
   App path does this too, since a superseded PR is not part of any `Recheck-Gates` trailer);
3. if the gate passes — another repair already fixed it — nothing else happens. If it still fails,
   the gate dispatches its agent again with fresh findings for the current code. A superseded
   stacked PR gives its agent attempt back (`dispatchRemediation` subtracts superseded PRs of the
   same label from the attempts), so this works with `remediation.max-attempts: 1`.

Regenerating a small fix from fresh findings is cheaper and safer than resolving conflict markers:
the agent keeps its scope rules (e.g. test files only) and the result is checked by the gate like
any other repair. It happens **once per remediation label and branch**; a second conflict gets
`remediation-blocked` and a request for human review.

### Rebased or force-pushed feature branches

A stacked PR's branch contains the commit it was built on. If the author rebases or force-pushes
the feature branch while the fix is open, that commit is no longer in the branch, yet the squash
merge can still succeed and silently bring back the removed content. Before merging, the relay
therefore checks that the stacked PR's base commit is still an ancestor of the branch head
(`compareCommitsWithBasehead` returns `identical` or `ahead`). The base commit comes from:

- the agent run that opened the PR: gh-aw stamps every PR with
  `<!-- gh-aw-agentic-workflow: …, id: <run id> -->`, and the run's `head_sha` is the commit the
  fix was built on;
- the lint auto-fix, which records `<!-- remediation-base: <sha> -->` in the PR body.

If the base is gone, the PR is superseded and regenerated once, exactly like a conflict (the
comment says "superseded after a rebase or force-push"). A PR without a recorded base, or whose agent
run no longer exists, is merged as before.

### Conflicts with `main`: native merge checks, human resolution

Feature-branch conflicts with `main` are a deliberate human exception, like a build failure that
has no fixer. GitHub's PR merge box detects these conflicts and blocks merging. There is no
standalone push-triggered conflict workflow or additional conflict polling.

GitHub [does not start `pull_request` workflows for a PR that has a merge conflict](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request).
Consequently, a conflicting PR may need human intervention before all checks finish. Its
`pr-quality` status may be absent on the new head or remain green if only `main` changed;
`pr-quality` is not a replacement for GitHub's native mergeability check.

The existing safeguards remain: the pipeline's context job stops an explicitly dispatched run
when GitHub reports a base conflict, and `evaluateVerdict` refuses a successful verdict for a
known conflict. These paths set `pr-quality` to **failure** (`Merge conflict with main: ...`) and
post resolution instructions once per head commit.

The author resolves the conflict and pushes the result, which starts validation again. A
conflict-only verdict is not treated as final for de-duplication. Stacked-fix conflict recovery
in the relay is unchanged. To additionally require validation against an up-to-date base before
merging, enable **Require branches to be up to date before merging** alongside the required
status checks.

## Copilot review comments

Once engineering passes, `review-request.yml` requests a Copilot code review.
Its inline comments are not left for the author to click through one by one:

1. **Intake** — `review-intake.yml` runs when Copilot submits the review and hands **every** open
   (unresolved, not outdated) Copilot comment to `fix-review-comments.lock.yml` in one dispatch, keyed by
   comment id. It only acts while `pr-quality` is green on the head commit, so it never races the gate
   agents; a review that arrived earlier (e.g. automatic review on PR open) is handed over by the
   review-request workflow once the gates pass. Because Copilot is the actor of the review event, the
   intake run is held for approval; so after requesting a review, `review-request.yml` checks
   every 20 seconds, for up to `REVIEW_WAIT_MINUTES` (default 15, at most 30), for a Copilot review of the
   head commit and hands it over as soon as it arrives. It stops early on a new commit or a closed PR,
   and the `verdict.yml` watchdog hands over a review that arrives later. `pr-quality` goes back to **pending** (`Addressing N Copilot review
   comment(s)`), and stays pending while the fixer runs, so the PR is not handed to a human mid-fix.
2. **One stacked PR** — the review-comments fixer decides each comment, applies the accepted ones (a
   `suggestion` block as written), runs lint and tests, and opens a single `review-remediation` PR
   whose body lists one `- applied <id>: …` / `- skipped <id>: <reason>` line per comment. If it
   skips everything it only comments.
3. **Relay** — merges it like any other repair, but re-checks **every** gate (a review fix can touch
   anything), then answers each Copilot thread: applied ones get "Applied in `<sha>`" and are
   resolved; skipped ones get the reason and stay open for the author.
4. **Confirmation review** — once the review fix passed every gate **and every Copilot comment was
   applied** (all Copilot threads resolved), the review-request workflow requests Copilot **once more** on
   the final commit. The fix commit dismissed any earlier Copilot approval; this review can approve
   the commit the human merges. `review-request.yml` waits for it the same way. While
   [`remediation.review-rounds`](../factory/FACTORY.md#what-happens-during-verification) (default 2)
   leaves a round, its comments go back to step 1; once the rounds are used up they are left to the
   author and acceptance is scheduled. With `2`: review → fix → confirmation review → fix →
   final confirmation review, whose comments are the author's.
   If a comment was skipped (its thread is still open), there is no confirmation review: Copilot
   does not remember earlier rounds and
   [may repeat comments](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-code-review#requesting-a-re-review-from-copilot)
   even after they were resolved or downvoted, so it would raise the skipped point again rather than
   approve. The open comments and the final approval are the author's.

Guard rails: at most `remediation.review-rounds` automatic fix rounds per PR, never more than
`remediation.max-attempts`. A further round only starts from Copilot's review of a commit no earlier
round started from, so a round whose comments were all skipped is not repeated. A new head needs a fresh review,
including after an acceptance correction or security fix. A pending request
or a completed review on this commit does not trigger another request.
If a skipped comment prevents confirmation, resolve it and request review manually.
A review fix that
conflicts with the branch is superseded like any other stacked PR ([Merge conflicts](#merge-conflicts)):
every gate is re-checked on the current head and, once they pass, the review-request workflow hands the
Copilot comments still open (not outdated by the conflicting change) to the review-comments fixer again —
the superseded round is given back once; a second conflict is blocked. Copilot code review must be
enabled for the repository.

**Copilot approvals** (repository Copilot code review settings, public preview): *Allow Copilot to
approve pull requests* lets the confirmation review approve the final commit. Keep *Allow Copilot
approvals to count toward merge requirements* **off**, or also require a code-owner/human approval:
otherwise a Copilot approval alone could satisfy branch protection and skip the human final approval.

## Recommended: GitHub App for bot pushes

With `GITHUB_TOKEN` only, every bot push to a feature branch leaves an approval-held
`pull_request` run ("Action required") next to the run that was dispatched for it. The only bot
push is the relay's squash-merge of stacked PRs (the lint autofix is a stacked PR too).
Configure a GitHub App to remove that noise:

1. Create a GitHub App (no webhook) with repository permissions **Contents: Read and write**,
   **Pull requests: Read and write** (Metadata: read is implied) and install it on this
   repository only.
2. Set the repository variable `PR_BOT_CLIENT_ID` to the App's client ID and the secret
   `PR_BOT_PRIVATE_KEY` to its private key.

When both are set (and the PR targets the default branch), the relay merges under the App
(`actions/create-github-app-token`) and the native `synchronize` run does the work that a
dispatch used to do:

| Bot push | Without the App | With the App |
| :--- | :--- | :--- |
| Relay squash-merge of stacked PRs | held run + relay re-checks the repaired gates | relay stops after merging; the pipeline run re-checks the repaired gates |
| Relay squash-merge of the autofix stacked PR | held run + relay checks every gate (none ran yet) | relay stops after merging; the pipeline run does the full check |

The relay writes a `Recheck-Gates: <gate ids>` trailer into each squash-merge commit message.
When a Bot-sent `synchronize` contains only such commits, the pipeline's context job switches to
**recheck** mode: it skips the full check and its `recheck` job calls the same `recheckGates` and
verdict logic the relay uses (repaired gates re-run, the others carried over). Earlier relay merges
whose re-check was replaced in the concurrency queue are folded in. When no gate was ever checked
before the merges (the autofix stacked PR is proposed before the gates run), there is nothing to
carry over and the push gets the full check. So does the last repair on top of passing gates (no
agent running, no stacked PR left) and any review or security fix:
the five engineering gates run together with one verdict. Any other push — human, force-push,
or a mix — gets the full check. Bot-sent pipeline runs queue instead of
cancelling each other, so a re-check is never lost.

Without the App (or if minting the token fails) the workflows fall back to the dispatch chain
above. Don't use a PAT as `GH_AW_CI_TRIGGER_TOKEN`: it would also make agent-opened stacked PRs
start runs, which the trigger filters exist to avoid.

## Manually re-running a hop

```bash
# Re-run the pipeline for PR 42 whose head branch is feat/my-change
# (force=true re-checks a revision that already has a pr-quality verdict)
gh workflow run pr-pipeline.yml --ref feat/my-change -f pr_number=42 -f force=true

# Re-run a single gate on the PR head branch (refs are resolved from the PR); it records
# gate/lint and updates pr-quality
gh workflow run gate-lint.yml --ref feat/my-change -f pr_number=42

# Recompute the pr-quality verdict from the gate statuses
gh workflow run verdict.yml -f pr_number=42

# Retry final security on the default branch after checking the run and any repairs
gh workflow run gate-security.yml -f pr_number=42 -f head_sha="$(gh pr view 42 --json headRefOid --jq .headRefOid)"

# Re-run an agent with custom findings
gh workflow run fix-tests.lock.yml --ref feat/my-change -f pr_number=42 -f findings="tests/foo.test.js fails"

# Consolidate stacked PRs and re-check the gates they repaired
gh workflow run relay.yml -f branch=feat/my-change
```

## Testing the workflows

`tests/workflows/` exercises the orchestration logic offline with Vitest (`npm run test:workflows`
or `npm test` at the repository root; app tests live in each `apps/<app>/` folder). The inline `actions/github-script` blocks are extracted from the workflow
YAML and executed against an in-memory fake of the GitHub API (`tests/workflows/helpers/harness.js`),
so the tests run the exact code that runs in Actions.

| Suite | Covers |
|---|---|
| `remediation.test.js` | Label helpers, `commentOnce`, `dispatchRemediation` (dispatch, already running, pending stacked PR, budget exhaustion, cancelled runs not counted, superseded stacked PRs refunded, truncation, API errors) |
| `pr-quality.test.js` | Revision fingerprint, `pr-quality` status round-trip and 140-char limit, pending agent detection, gate statuses and `<id>-passed` labels, `remediationInProgress` (incl. blocked stacked PRs), `recheckGates` (incl. metadata revisions), every `evaluateVerdict` outcome (incl. base-conflict guards and deduplicated resolution instructions), the `sweepStalled` watchdog, `mergeability` polling and `stackedBase` (base from the marker or the agent run; intact, rebased, unknown) |
| `pr-pipeline.test.js` | Triggers/concurrency/job graph (autofix, parallel gates), context job (new revision, stale/fork runs, duplicate verdict skip, metadata/decision-label changes, `force`, re-run attempts, closed/stacked PRs, wrong ref, merged autofix gets the full check, conflicts with `main`), autofix stacked PR and relay hand-off, verdict job |
| `relay.test.js` | Stacked PR merge (drafts, failures, branch cleanup), per-gate re-check with carried results, one full check after the last repair on passing gates, parallel repairs, repairs without a new commit, waiting for the pipeline, final failure, the autofix stacked PR, conflicting stacked PRs (superseded and regenerated once, then blocked; App path), stacked PRs built before a rebase or force-push (base from the agent run or the auto-fix marker; superseded once, then blocked; unknown base merged), Copilot review fixes (every gate re-checked, threads answered and resolved, conflicts superseded once, then blocked) |
| `review.test.js` | Copilot review handling: `addressCopilotReview` (one batched dispatch, thread filtering, gates must be green, review rounds per PR, a further round only for a new reviewed commit, skipped PRs), decision parsing, `copilotReviewRequest` (first review, a confirmation after each merged review fix, never twice for one commit; comments after the last round left to the author), `review-intake.yml`, dispatcher and watchdog hand-over, `awaitCopilotReview` (bounded wait after the request: review of the head commit, new commit, closed PR, timeout), `pr-quality` held pending while the fixer runs |
| `gates.test.js` | Every gate's handlers (metadata, lint, build, tests, docs, security, review-request workflow), *Record gate result* steps, standalone `verdict` jobs, `verdict.yml` |
| `agents.test.js` | gh-aw agent contracts: declarative (no scripted steps/jobs), skipped on the default branch, dispatch-only, no direct pushes or gate-label removal, stacked labels match gates, lock files in sync, the shared relay hand-off compiled into every `conclusion` job (`agent_result` for repairs, no changes, crashes and failed safe outputs) |

Run `gh aw compile` after editing an agent `.md` file; `agents.test.js` fails when a lock file's
safe outputs or relay hand-off no longer match the source.
