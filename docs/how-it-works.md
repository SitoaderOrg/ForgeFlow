# How ForgeFlow works

The detailed reference behind the [readme](../readme.md): labels, gates,
workflows and how they fit together.

ForgeFlow turns product intent into a GitHub issue, hands approved work to the native Copilot coding agent, and checks the delivered behavior against that issue before human merge.

### Open an issue. What happens next?

Use `/forge` to turn a request into an issue, or open one with a [GitHub issue form](../.github/ISSUE_TEMPLATE). Describe the outcome, scope and how to tell it worked. ForgeFlow triages eligible issues automatically. Read **Next** in the issue comment to see whose turn it is.

**Work type** describes the request with a label shared by issues and pull requests. For example, `bug` means something is broken; it does **not** assign Copilot. The **next-step label** tells you what to do:

| Label | Next step |
| --- | --- |
| `needs-clarification` | Author: update the issue body with the missing details. |
| `needs-planning` | Author and maintainers: resolve the design or split the work. |
| `needs-approval` | Maintainer: review the issue, clear blockers and authorize it if appropriate. |
| `agent-approved` | ForgeFlow verifies approval and waits for prerequisites, then assigns Copilot. No manual assignment is needed. |

The current [factory policy](../factory/FACTORY.md) allows eligible work to start without manual approval. Questions and investigations don't start coding. See [supported work types and how to extend them](intent-to-acceptance.md#issue-work-types).

After assignment, Copilot opens a pull request. Engineering checks, code review, independent acceptance and final security checks run before a human decides whether to merge.

**Setting up the factory?** Start with `/forge-onboard` to check readiness without changing settings, or `/forge-onboard apps/<app>` to [onboard an application](../apps/README.md#onboard-an-existing-app). See [setup, issue format and recovery](intent-to-acceptance.md) for details.

### End-to-End PR Quality Flow

1. **Gate: PR metadata**: Checks that agent and approved work links its current approved issue, and that the PR stays within the size budget. The first five gates run in parallel after lint autofix.
2. **Linters & Static Formatters**: Prettier, ESLint, Stylelint, `gofmt` (runs standard linters).
3. **Build Verification**: Runs recognized build or compilation commands in changed apps. Confirm the actual commands during onboarding.
4. **Automated Testing & Coverage**: Runs supported app test suites. Test selection and coverage enforcement depend on the runner; the configured coverage target defaults to 80%.
5. **Documentation drift**: Checks whether each affected app's guides still describe its actual behavior.
6. **Repair and recheck**: The [relay](remediation-chaining.md) merges only eligible, in-scope repairs into the feature branch. Targeted checks save time during repairs, but `pr-quality` requires all five checks on the same commit.
7. **Copilot review**: Review the current head. Each automatic fix round (`remediation.review-rounds`, default 2) addresses all open comments in one stacked PR, and Copilot reviews the result again; comments after the last round are left to the author.
8. **Acceptance**: `gate/acceptance` verifies approved criteria, scope, maintainability and the review guide. A demonstrated mismatch can trigger one correction request on a Copilot PR.
9. **[Final security](security.md)**: CodeQL and Dependency Review run in parallel. GitHub supplies the native PR comparison. A security fix restarts engineering, review, acceptance and security on the new commit.
10. **Human approval**: A maintainer reviews the evidence and merges the parent PR.

```mermaid
flowchart TD
    PR([PR into main changing apps/]) --> Autofix[Lint autofix]
    Autofix --> Gates
    subgraph Gates [Engineering gates in parallel]
        Meta[Metadata: issue link and size]
        Lint[Lint and format]
        Build[Build]
        Tests[Tests and coverage]
        Docs[Docs drift]
    end
    Meta & Build -->|failed| Author([Author fixes and pushes])
    Lint & Tests & Docs -->|failed| Fixers[Fix agent per failed gate, stacked PR]
    Fixers --> Relay[Relay merges in-scope fixes and re-checks]
    Gates & Relay --> Verdict{pr-quality: all green on one commit?}
    Verdict -->|yes| Review[Copilot review]
    Review -->|comments and a round left| ReviewFix[Fix: review comments, stacked PR]
    ReviewFix --> Relay
    Review -->|no comments or rounds used up| Acceptance[Acceptance against the issue criteria]
    Acceptance -->|mismatch on a Copilot PR| Correction[One correction request to Copilot]
    Correction -->|new push| PR
    Acceptance -->|passed or not applicable| Security[Final security: CodeQL and Dependency Review]
    Security -->|alerts| SecFix[CodeQL or dependency fixer, stacked PR]
    SecFix --> Relay
    Security -->|passed| Merge([Human approval and merge])
```

### What to review

Read the active PR labels without opening a workflow run:

| Stage | Completed | Failure or action |
| --- | --- | --- |
| Metadata | `metadata-passed` | `metadata-failed` |
| Lint | `lint-passed` | `lint-failed` |
| Build | `build-passed` | `build-failed` |
| Tests | `tests-passed` | `tests-failed` |
| Documentation | `docs-passed` | `docs-failed` |
| Copilot review | `review-completed` | `review-action-required` |
| Acceptance | `acceptance-passed` | `acceptance-failed` |
| Security | `security-passed` | `security-failed` |

`review-completed` means Copilot reviewed this commit, not that a human approved it.
No result label means no current verdict is displayed, including when a check
was skipped or a repair is in progress. Trust the commit checks for merge decisions.

Follow the **ForgeFlow delivery** comment on the issue for the current stage and next action. Review the parent PR, including the links to automated repairs and the evidence for each acceptance criterion. A green build alone does not mean the requested outcome was delivered.

Use `/forge-insights` to measure actual lead time, manual interventions, first-pass acceptance and repair outcomes. Compare similar work over time rather than assuming a fixed speedup.

### Architectural Rule of Thumb

- **Regular GitHub Actions:** Deterministic, binary (pass/fail), fast, reproducible tasks (compiling, running test runners, linting, scanning). -> (fast, zero token cost, reproducible).
- **`gh-aw` (English Agentic Workflows):** Tasks requiring **reasoning, semantic understanding, synthesis, or code generation**. -> (using English in Markdown).
- **Auto-Cancellation & Concurrency Control:** The orchestrator (`pr-pipeline.yml`) owns a per-PR `concurrency` group: a newer human push cancels the obsolete check, while dispatched and bot runs queue behind it and are de-duplicated per revision via the `pr-quality` status; verdicts are serialized per PR. Reusable gates intentionally declare no workflow-level concurrency (it would deadlock with the caller's group), and agent jobs are serialized to respect Copilot inference rate limits.
- **No PAT for engineering remediation:** The pipeline chains runs with `workflow_dispatch` — see [Remediation Chaining Without PATs](remediation-chaining.md). An optional repository-scoped GitHub App makes bot pushes start the pipeline natively. Native coding-agent assignment and its one correction request separately require a [user token](intent-to-acceptance.md#setup).

### Documentation & Implemented Modules

- [Factory setup & repository settings](../factory-setup.md)
- [Pre-Flight Gate: PR metadata & Validation](metadata.md)
- [Agentic Workflows Compilation & Verification](agentic-workflows-compilation.md)
- [Polyglot Linters & Fix: Lint & format](lint.md)
- [Polyglot Build & Compilation Verification](build.md)
- [Polyglot Automated Testing & Fix: Tests](tests.md)
- [GitHub Code Security & PR Security Fixers](security.md)
- [Documentation Drift & Autonomous Documentation Updater](docs-drift.md)
- [Remediation Chaining Without PATs (dispatch, relay & guard rails)](remediation-chaining.md)
- [Automated Consolidation, Copilot Review & Developer Sign-Off](review.md)

### Naming convention

Workflow files and names share a role prefix, so the Actions sidebar groups them and every run title names its target (e.g. `Fix: Lint & format · PR #35`):

| Prefix | Role | Files |
| :--- | :--- | :--- |
| **PR Pipeline** | Entry point for every feature PR into `main` | `pr-pipeline.yml` |
| **Gate:** | Checks one aspect and records `gate/<id>`; never changes code | `gate-*.yml` |
| **Scan:** | Code scanning shared by a gate and `main` (push and schedule) | `scan-*.yml` |
| **PR scope:** / **Auto Label:** | Signals a PR update and applies path labels from the default branch | `pr-scope.yml`, `auto-label.yml` |
| **Issue intake** | Receives issue events; starts triage for eligible work and assigns Copilot only after authorization | `issue-intake.yml` |
| **Issue Triage** | Assesses the issue; a trusted publisher applies labels and sends authorized work back to intake for assignment | `issue-triage.md` |
| **Gate: Acceptance criteria** | Verifies the approved issue after engineering review | `gate-acceptance.md` |
| **Fix:** | gh-aw agent that repairs one failing gate through a stacked PR | `fix-*.md` |
| **Relay:** | Merges stacked fixes into the feature branch and re-checks the repaired gates | `relay.yml` |
| **Review:** | Requests Copilot code review and hands its comments to the review-comments fixer | `review-*.yml` |
| — | `pr-quality` verdict and watchdog | `verdict.yml` |

### 1. Standard GitHub Actions Workflows

- **PR Pipeline (`pr-pipeline.yml`)**: Single entry point orchestrating individual modular workflows as parallel gates (after an autofix job) and publishes the `pr-quality` verdict. Runs on `pull_request` for PRs into `main` that change files under `apps/` (framework-only PRs are not checked) and on `workflow_dispatch(pr_number, force)` (manual re-checks and the final check after repairs).
- **Gate: PR metadata (`gate-metadata.yml`)**: Checks the approved-issue link and the PR size budget (reusable; also `workflow_dispatch`).
- **Gate: Lint & format (`gate-lint.yml`)**: Polyglot linting using Super-Linter (reusable; also `workflow_dispatch`).
- **Gate: Build (`gate-build.yml`)**: Compiles and builds each changed app in `apps/<app>/` (reusable; also `workflow_dispatch`).
- **Gate: Tests & coverage (`gate-tests.yml`)**: Polyglot test runner with policy-defined coverage where supported, run inside each changed app in `apps/<app>/` (reusable; also `workflow_dispatch`).
- **Gate: Security (`gate-security.yml`)**: Dispatched on the default branch for the reviewed and accepted head. [Configure the native check threshold and required statuses](../factory-setup.md) before rollout.
- **Scan: CodeQL (`scan-codeql.yml`)**: The repository's only CodeQL configuration (GitHub's default setup stays disabled). Analyzes the PR head for the security gate and uploads the results to the PR; also scans `main` on push and weekly.
- **Gate: Docs drift (`gate-docs.yml`)**: Checks the PR diff against each affected app's guides. Only a specific documentation mismatch triggers a docs repair; unavailable evidence blocks the gate without a repair. See [Docs gate outcomes](docs-drift.md).
- **PR scope / Auto Label**: `pr-scope.yml` signals updates targeting `main` without a checkout or token permissions. `auto-label.yml` runs on the default branch, verifies the current PR, adds path labels without removing manual labels, and reports application checks as not applicable only for verified framework-only work without an implementation contract.
- **Review: request (`review-request.yml`)**: Requests review when engineering passes on a new head (including a confirmation review after each merged review fix), hands the comments to the fixer while a round is left and posts a consolidated summary.
- **Review: Copilot intake (`review-intake.yml`)**: When Copilot submits a review, hands all of its open comments to the review-comments fixer in one batch (see [Copilot review comments](remediation-chaining.md#copilot-review-comments)).
- **Relay: merge stacked fixes (`relay.yml`)**: Consolidates eligible repairs on the feature branch. The last repair and any review or security fix restart the full pipeline. A conflicting repair may be regenerated once.
- **Verdict & watchdog (`verdict.yml`)**: Recomputes `pr-quality` after a gate recheck. Its hourly sweep also checks for missed dependency completions, stalled handoffs and stale acceptance.
- **Shared gate helper (`.github/scripts/remediation.cjs`)**: Label management and deduplicated, budgeted agent dispatch.

Feature-branch conflicts with `main` are a human exception: GitHub's PR merge box detects them and
blocks merging, without a separate push-triggered conflict workflow. Existing pipeline/verdict
guards still stop on known base conflicts; the author resolves them and pushes to restart
validation. Stacked-fix conflict recovery remains automatic and bounded
(see [Merge conflicts](remediation-chaining.md#merge-conflicts)).

### 2. `gh-aw` Workflows (Natural Language Markdown)

- **Issue Triage (`issue-triage.md`)**: Assesses new issues, title/body edits and eligible clarification replies. The model stages data only; trusted code manages labels and [delegation](intent-to-acceptance.md#intake-and-authorization).
- **Gate: Acceptance criteria (`gate-acceptance.md`)**: Checks approved criteria against a pinned PR head. A trusted publisher verifies the contract and evidence shape before posting a commit status and PR report.
- **Fix: Lint & format (`fix-lint.md`)**: Dispatched by the lint gate (`lint-failed`) with the per-linter Super-Linter output. Automatically formats and resolves linter errors and opens a stacked PR (`lint-remediation`) that is auto-merged into the PR branch.
- **Fix: Tests (`fix-tests.md`)**: Dispatched by the test gate (`tests-failed`) with failing tests and coverage. Drafts missing unit tests and boundary cases in a stacked PR.
- [Fix: CodeQL alerts, Fix: Dependencies, Fix: Secrets (`fix-codeql.md`, `fix-dependencies.md`, `fix-secrets.md`)](../.github/workflows/fix-codeql.md): Remediates vulnerabilities and alerts via stacked PRs.
- [Fix: Docs (`fix-docs.md`)](../.github/workflows/fix-docs.md): Proposes a Markdown-only repair for gaps identified by the independent [Docs assessor](../.github/workflows/gate-docs-assessment.md). It cannot exempt its own work.
- [Fix: Copilot review comments (`fix-review-comments.md`)](../.github/workflows/fix-review-comments.md): Dispatched with every open Copilot review comment once the gates pass. Applies or skips each one (with a reason) in a single stacked PR (`review-remediation`); the relay re-checks every gate and answers each Copilot thread.

### 3. Applications (`apps/`)

The repository separates the framework from the projects it guards:

| Path | Contents |
| :--- | :--- |
| `apps/<app>/` | One self-contained project per folder: its own manifest, lockfile, sources, tests, build and test config, and local guides. Gate support varies by stack and layout. |
| `.github/`, `docs/`, `tests/workflows/` | The ForgeFlow framework: workflows, agents, scripts, their documentation and offline tests. |
| Repository root | Framework tooling (`package.json`) and the shared lint configs (`.eslintrc.json`, `.prettierrc`, ignore files) that Super-Linter applies to every app. |

To put a project under ForgeFlow, add it as a new folder in `apps/` (see [apps/README.md](../apps/README.md)). The PR Pipeline runs only for PRs that change something under `apps/`, and the Build and Tests gates run only for the apps a PR changes, from inside each app folder.

Framework commands (repository root, after `npm ci`):

- **Lint**: `npm run lint` (ESLint, Prettier, HTMLHint — the same configs Super-Linter uses in CI); `npm run lint:fix` to auto-fix.
- **Test the factory**: `npm run test:workflows` runs offline checks. See the [scenario guide](factory-scenarios.md) for expected decisions, suite names and hosted checks.

#### Sample application: Ferret Heist (`apps/ferret-heist`)

A standalone, zero-deployment 2D stealth action browser game built for testing the PR gate and autonomous remediation loops. Run these commands from `apps/ferret-heist/` after `npm ci`:

- **Run Directly**: Open `apps/ferret-heist/index.html` in any browser, or run `npm run dev` / `npm run preview`.
- **Verify Build**: `npm run build` (builds bundled assets into `apps/ferret-heist/dist/`).
- **Execute Tests & Coverage**: `npm test` or `npm run test:cov` (Vitest; see `quality.coverage-threshold` in [the factory policy](../factory/FACTORY.md)).
- **Chaos Testing**:
  - Break a test in `apps/ferret-heist/tests/ferret.test.js` to trigger the **Fix: Tests** loop.
  - Introduce lint formatting issues in `apps/ferret-heist/` to trigger the **Fix: Lint & format** loop.
  - Break compilation or syntax to trigger the **Gate: Build** loop.
