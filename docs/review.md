# Step 7: Automated Consolidation, Copilot Review & Developer Sign-Off

This module solves **notification and review fatigue** by automatically consolidating agentic stacked PRs into the developer's branch with transparent audit trails, requesting GitHub Copilot semantic review, and guiding the developer through a single final sign-off.

---

## 💡 Why This Framework is Relevant: Solving Review Fatigue

Without consolidation, autonomous agents running in parallel can overwhelm engineers with disjointed pull requests, repetitive CI runs, and constant context switching:

- **Zero Human Churn**: Developers aren't interrupted every 5 minutes to review 4 minor stacked PRs. The pipeline auto-merges them into the feature branch.
- **Auditability & Traceability**: Because each agent created its own stacked PR, there is a clean git history and PR record for *why* a test was added or a security patch was merged.
- **Transparency via Comments**: Commenting on the parent PR keeps the author informed of everything that was auto-merged.
- **Final Single Review**: Copilot reviews the final, clean, remediated branch, and the human author only does **one comprehensive review** of all auto-remediated changes plus Copilot's review feedback.

### Impact on Delivery & Velocity

| Metric | Traditional Human-Only CI/CD | ForgeFlow |
| :--- | :--- | :--- |
| **Average Time-to-Merge (TTM)** | **2 to 5 business days** (waiting for peer reviewers to wake up, point out missing tests, request formatting fixes, wait for changes, re-review) | **15 to 45 minutes** |
| **CI/CD Pipeline Run Time** | 3 to 10 minutes per push | 2 to 5 minutes per push |
| **Review Cycles** | 3–4 back-and-forth round trips over days | **1 single review session** by the developer |

---

## Architecture Overview

```mermaid
flowchart TD
    PR[Contributor Opens PR] --> Pipeline[Engineering in parallel: Metadata, Lint, Build, Tests, Docs]
    
    Pipeline -->|Repairable failure| Agents[Remediation agents open stacked PRs]
    
    subgraph Auto_Consolidation [Review & Auto-Consolidation Stage]
        Agents --> AutoMerge[Auto-Merge Stacked PRs\n.github/workflows/relay.yml\nSquash commit per agent, as soon as it finishes]
        AutoMerge --> CommentParent[Post Audit Trail Comment on Parent PR\nDirect links to merged PR & commit SHA]
    end

    AutoMerge -->|other repairs in flight| SyncBranch[Re-check only the repaired gate\nother gates carried over]
    AutoMerge -->|last repair, review or security fix| Pipeline
    SyncBranch --> Verdict{pr-quality verdict}
    Pipeline --> Verdict
    Verdict -->|all green, some carried over:\none final full run| Pipeline
    Verdict -->|still failing, nothing repairing| Fail([❌ pr-quality failure])

    Verdict -->|✅ all green on this commit| Dispatcher[Review: request\n.github/workflows/review-request.yml]

    Dispatcher --> RequestCopilot[Request GitHub Copilot Code Review\nDeep semantic & architectural analysis]
    Dispatcher --> PostSummary[Post Consolidated Summary on Parent PR\nItemized links to all auto-merged PRs]

    RequestCopilot --> InlineFeedback[Copilot leaves inline comments]
    InlineFeedback --> ReviewFixer[Fix: Copilot review comments\n.github/workflows/fix-review-comments.md\nAll comments in one stacked PR: review-remediation]
    ReviewFixer --> AutoMerge

    RequestCopilot -->|Review settled| Acceptance[gate/acceptance: verify approved issue]
    Acceptance -->|Mismatch on Copilot PR: once| Correction[Ask Copilot for a correction]
    Correction --> Pipeline
    Acceptance -->|Passed or not applicable| Security[gate/security: CodeQL and Dependency Review]
    Security -->|Actionable failure| Agents
    Security -->|Passed| DeveloperReview[Developer Final Review & Approval]

    DeveloperReview --> MergeMain([🚀 Human approves & merges into Main])
```

---

## 1. Relay: merge stacked fixes (`.github/workflows/relay.yml`)

Instead of pinging the developer to manually review and merge 3–4 separate stacked PRs (the relay is dispatched by each agent run's `conclusion` job when it ends, whatever its result, because PRs created with `GITHUB_TOKEN` only raise approval-held `pull_request` runs — see [Remediation Chaining](remediation-chaining.md)):
- **Automatic Ingestion**: Automatically merges valid remediation PRs with labels (`lint-remediation`, `tests-remediation`, `security-remediation`, `docs-remediation`, `review-remediation`) targeting the feature branch.
- **Ready & Squash & Delete**: Marks draft stacked PRs ready, squashes the remediation commit into the developer's feature branch and deletes the temporary agent branch.
- **Conflicts regenerate, not resolve**: A stacked PR that conflicts with the feature branch (an earlier fix changed the same lines) is closed as `remediation-superseded`; its gate is re-checked on the current head and, if still failing, its agent regenerates the fix there — once, without spending the retry budget. See [Merge conflicts](remediation-chaining.md#merge-conflicts).
- **Recheck**: During parallel engineering repairs, only affected gates rerun. The last repair, a review fix or a security fix triggers the full engineering pipeline. Carried results cannot certify the new commit.
- **Transparent Audit Trail**: Posts a comment directly to the parent PR:
  > **🤖 Autonomous Remediation Auto-Merged**:
  > - **Stacked PR**: [#12 - test: add unit test coverage for PR changes](url)
  > - **Merged Commit**: [`a1b2c3d`](url)

---

## 2. Review: request (`.github/workflows/review-request.yml`)

Engineering success is not product acceptance. The review request, late review intake
and watchdog coordinate the separate [acceptance gate](intent-to-acceptance.md#verification-and-recovery).

Once engineering passes and stacked PRs are settled:
- **Verifies engineering**: Requires successful `pr-quality` on this revision and checks for open stacked PRs. Result labels neither grant nor block review.
- **Shows current feedback**: `review-completed` means Copilot reviewed this commit, not approval. `review-action-required` marks open, non-outdated Copilot feedback left to the author after the last automatic round or when it cannot run. The existing review watchdog refreshes the display after resolution or dismissal. A pending review or active repair is not marked complete.
- **Requests GitHub Copilot Code Review**: Requests review on the current commit unless already pending or reviewed, subject to the skipped-comment rule below.
- **Waits for the requested review**: checks for Copilot's review of the head commit for up to `REVIEW_WAIT_MINUTES` (default 15), because the intake run is held for approval when Copilot is its actor. Its comments go to the fixer as soon as it arrives while `remediation.review-rounds` leaves a round; otherwise they are left to the author, and acceptance is scheduled right after. It stops early on a new commit or a closed PR; a review arriving later is handled by the watchdog.
- **Reports missing reviews**: for approved work, a rejected request blocks acceptance rather than claiming a review was requested. See [recovery and manual retry](intent-to-acceptance.md#verification-and-recovery) for interrupted handoffs.
- **Posts Consolidated Summary**:
  - Itemizes every auto-merged remediation PR and commit with direct links.
  - Explains that Copilot's comments are addressed automatically and what is left for the developer.

---

## 3. Copilot Review Fixes (`.github/workflows/fix-review-comments.md`)

When Copilot submits its review, `review-intake.yml` hands **all** of its open comments to the review-comments fixer in one batch:
- **One stacked PR for the whole review** (`fix(review): …`, label `review-remediation`): only necessary in-scope changes are applied together. Suggestions are not authorization to expand scope. Lint and tests are run, and the PR body lists an `applied` / `skipped` decision with a reason for every comment.
- **Merged and re-checked like any repair**: the relay squash-merges it and re-checks **every** gate on the new commit.
- **Every thread answered**: applied comments get "Applied in `<sha>`" and are resolved; skipped ones get the agent's reason and stay open for the developer.
- **One automatic repair round per PR, review per commit**: Copilot confirms a merged review fix when every comment was applied. With skipped comments, resolve them and request review manually. A later push, including an acceptance or security correction, needs a fresh review of its exact SHA. That does not renew the repair budget. Further feedback is for the author.

See [Copilot review comments](remediation-chaining.md#copilot-review-comments) for the guard rails.

---

## 4. Human Final Approval

Only stacked remediation PRs are merged automatically, and only into the feature branch. The feature PR is never merged by automation:
- **`pr-quality` commit status**: all five engineering checks must pass on this head. Carried results trigger a full run first (see [Remediation Chaining](remediation-chaining.md)).
- **Human merge**: check `pr-quality`, `gate/acceptance` and `gate/security`, including scope, maintainability and review guide evidence for approved work. A maintainer approves and merges the PR into `main`.
