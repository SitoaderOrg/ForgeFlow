# ForgeFlow

**Build, inspect, repair, review.**

ForgeFlow turns product intent into a GitHub issue, hands approved work to the native Copilot coding agent, and checks the delivered behavior against that issue before human merge.

### From intent to acceptance

[FACTORY.md](FACTORY.md) defines the operating mode, issue and PR contracts, delegation, lifecycle labels, quality limits and repair budget. Validate it with `npm ci` and `npm run factory:check`. The checked-in mode is **autonomous**: publishing or editing an eligible issue can start a Copilot coding session. Human merge remains separate.

Start with `/forge-onboard` to check repository readiness without changing settings. It previews [managed label changes](docs/intent-to-acceptance.md#repository-labels) for separate approval. For a new application, use `/forge-onboard apps/<app>` to [prepare its documentation and check factory compatibility](apps/README.md#onboard-an-existing-app).

1. **Describe the outcome.** Use `/forge` or a [GitHub form](.github/ISSUE_TEMPLATE) for a feature, bug, documentation change, engineering task or investigation. The skill gathers context, challenges ambiguity and drafts issues for approval. Investigations request findings, not code.
2. **Review the contract.** Missing fields on typed drafts can be flagged without AI. One triage assessment handles meaning, duplicates, impact, complexity and risk. Policy can authorize trusted, well-scoped work for one `apps/<app>` path, including explicitly allowed medium risk or size. Otherwise resolve questions, plan smaller slices or ask a maintainer to clear blockers and apply the authorization label.
3. **Delegate.** A deterministic Action records approval, waits for [native prerequisites](docs/intent-to-acceptance.md#dependencies-and-assignment) to merge and adds Copilot without replacing other assignees. Copilot implements the change and links the issue with `Closes #N`.
4. **Verify.** Engineering checks include a [reviewability budget](docs/metadata.md#reviewability). Copilot reviews the commit, an independent agent verifies approved outcomes, then Security checks the same commit. Require `pr-quality`, `gate/acceptance` and `gate/security` before human approval.

See [setup, issue format, evidence and recovery](docs/intent-to-acceptance.md). Use `/forge-insights` for an on-demand review of delivery times, recurring mismatches and missing evidence. No separate cloud automation or mandatory spec document is needed.

### End-to-End PR Quality Flow

1. **Gate: PR metadata**: Checks required description sections, naming conventions, applicable issue links, acceptance evidence and reviewability. The first five gates run in parallel after lint autofix.
2. **Linters & Static Formatters**: Prettier, ESLint, Stylelint, `gofmt` (runs standard linters).
3. **Build Verification**: Runs recognized build or compilation commands in changed apps. Confirm the actual commands during onboarding.
4. **Automated Testing & Coverage**: Runs supported app test suites. Test selection and coverage enforcement depend on the runner; the configured coverage target defaults to 80%.
5. **Documentation drift**: Detects application changes without corresponding documentation.
6. **Repair and recheck**: The [relay](docs/remediation-chaining.md) merges only eligible, in-scope repairs into the feature branch. Targeted checks save time during repairs, but `pr-quality` requires all five checks on the same commit.
7. **Copilot review**: Review the current head. One automatic repair round per PR addresses comments in a single stacked PR.
8. **Acceptance**: `gate/acceptance` verifies approved criteria, scope, maintainability and the review guide. A demonstrated mismatch can trigger one correction request on a Copilot PR.
9. **[Final security](docs/security.md)**: CodeQL and Dependency Review run in parallel. GitHub supplies the native PR comparison. A security fix restarts engineering, review, acceptance and security on the new commit.
10. **Human approval**: A maintainer reviews the evidence and merges the parent PR.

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
- **No PAT for engineering remediation:** The pipeline chains runs with `workflow_dispatch` — see [Remediation Chaining Without PATs](docs/remediation-chaining.md). An optional repository-scoped GitHub App makes bot pushes start the pipeline natively. Native coding-agent assignment and its one correction request separately require a [user token](docs/intent-to-acceptance.md#setup).

### Documentation & Implemented Modules

- [Prerequisites & Repository Settings](prereqs.md)
- [Pre-Flight Gate: PR metadata & Validation](docs/metadata.md)
- [Agentic Workflows Compilation & Verification](docs/agentic-workflows-compilation.md)
- [Polyglot Linters & Fix: Lint & format](docs/lint.md)
- [Polyglot Build & Compilation Verification](docs/build.md)
- [Polyglot Automated Testing & Fix: Tests](docs/tests.md)
- [GitHub Code Security & PR Security Fixers](docs/security.md)
- [Documentation Drift & Autonomous Documentation Updater](docs/docs-drift.md)
- [Remediation Chaining Without PATs (dispatch, relay & guard rails)](docs/remediation-chaining.md)
- [Automated Consolidation, Copilot Review & Developer Sign-Off](docs/review.md)

### Naming convention

Workflow files and names share a role prefix, so the Actions sidebar groups them and every run title names its target (e.g. `Fix: Lint & format · PR #35`):

| Prefix | Role | Files |
| :--- | :--- | :--- |
| **PR Pipeline** | Entry point for every feature PR into `main` | `pr-pipeline.yml` |
| **Gate:** | Checks one aspect and records `gate/<id>`; never changes code | `gate-*.yml` |
| **Scan:** | Code scanning shared by a gate and `main` (push and schedule) | `scan-*.yml` |
| **PR scope:** / **Auto Label:** | Signals a PR update and applies path labels from the default branch | `pr-scope.yml`, `auto-label.yml` |
| **Issue Triage** | Assesses one revision; a separate publisher applies the factory policy | `issue-triage.md` |
| **Issue:** | Routes intake and hands authorized issues to Copilot | `issue-assign-copilot.yml` |
| **Gate: Acceptance criteria** | Verifies the approved issue after engineering review | `gate-acceptance.md` |
| **Fix:** | gh-aw agent that repairs one failing gate through a stacked PR | `fix-*.md` |
| **Relay:** | Merges stacked fixes into the feature branch and re-checks the repaired gates | `relay.yml` |
| **Review:** | Requests Copilot code review and hands its comments to the review-comments fixer | `review-*.yml` |
| — | `pr-quality` verdict and watchdog | `verdict.yml` |

### 1. Standard GitHub Actions Workflows

- **PR Pipeline (`pr-pipeline.yml`)**: Single entry point orchestrating individual modular workflows as parallel gates (after an autofix job) and publishes the `pr-quality` verdict. Runs on `pull_request` for PRs into `main` that change files under `apps/` (framework-only PRs are not checked) and on `workflow_dispatch(pr_number, force)` (manual re-checks and the final check after repairs).
- **Gate: PR metadata (`gate-metadata.yml`)**: Validates branch names, PR templates, and Conventional Commit titles (reusable; also `workflow_dispatch`).
- **Gate: Lint & format (`gate-lint.yml`)**: Polyglot linting using Super-Linter (reusable; also `workflow_dispatch`).
- **Gate: Build (`gate-build.yml`)**: Compiles and builds each changed app in `apps/<app>/` (reusable; also `workflow_dispatch`).
- **Gate: Tests & coverage (`gate-tests.yml`)**: Polyglot test runner with policy-defined coverage where supported, run inside each changed app in `apps/<app>/` (reusable; also `workflow_dispatch`).
- **Gate: Security (`gate-security.yml`)**: Dispatched on the default branch for the reviewed and accepted head. [Configure the native check threshold and required statuses](prereqs.md) before rollout.
- **Scan: CodeQL (`scan-codeql.yml`)**: The repository's only CodeQL configuration (GitHub's default setup stays disabled). Analyzes the PR head for the security gate and uploads the results to the PR; also scans `main` on push and weekly.
- **Gate: Docs drift (`gate-docs.yml`)**: Fails when application code under `apps/` changes without Markdown documentation in that app, unless the doc agent recorded `docs-not-required` (reusable; also `workflow_dispatch`).
- **PR scope / Auto Label**: `pr-scope.yml` signals updates targeting `main` without a checkout or token permissions. `auto-label.yml` runs on the default branch, verifies the current PR, adds path labels without removing manual labels, and reports application checks as not applicable only for verified framework-only work without an implementation contract.
- **Review: request (`review-request.yml`)**: Requests review when engineering passes on a new head, hands the first review's comments to the fixer and posts a consolidated summary.
- **Review: Copilot intake (`review-intake.yml`)**: When Copilot submits a review, hands all of its open comments to the review-comments fixer in one batch (see [Copilot review comments](docs/remediation-chaining.md#copilot-review-comments)).
- **Relay: merge stacked fixes (`relay.yml`)**: Consolidates eligible repairs on the feature branch. The last repair and any review or security fix restart the full pipeline. A conflicting repair may be regenerated once.
- **Verdict & watchdog (`verdict.yml`)**: Recomputes `pr-quality` after a gate recheck. Its hourly sweep also checks for missed dependency completions, stalled handoffs and stale acceptance.
- **Shared gate helper (`.github/scripts/remediation.cjs`)**: Label management and deduplicated, budgeted agent dispatch.

Feature-branch conflicts with `main` are a human exception: GitHub's PR merge box detects them and
blocks merging, without a separate push-triggered conflict workflow. Existing pipeline/verdict
guards still stop on known base conflicts; the author resolves them and pushes to restart
validation. Stacked-fix conflict recovery remains automatic and bounded
(see [Merge conflicts](docs/remediation-chaining.md#merge-conflicts)).

### 2. `gh-aw` Workflows (Natural Language Markdown)

- **Issue Triage (`issue-triage.md`)**: Assesses new issues, title/body edits and eligible clarification replies. The model stages data only; trusted code manages labels and [delegation](docs/intent-to-acceptance.md#intake-and-authorization).
- **Gate: Acceptance criteria (`gate-acceptance.md`)**: Checks approved criteria against a pinned PR head. A trusted publisher verifies the contract and evidence shape before posting a commit status and PR report.
- **Fix: PR metadata (`fix-metadata.md`)**: Dispatched by the PR metadata gate (`metadata-failed`). Summarizes broad diffs into clean, template-compliant PR descriptions and Conventional Commit titles when missing.
- **Fix: Lint & format (`fix-lint.md`)**: Dispatched by the lint gate (`lint-failed`) with the per-linter Super-Linter output. Automatically formats and resolves linter errors and opens a stacked PR (`lint-remediation`) that is auto-merged into the PR branch.
- **Fix: Tests (`fix-tests.md`)**: Dispatched by the test gate (`tests-failed`) with failing tests and coverage. Drafts missing unit tests and boundary cases in a stacked PR.
- [Fix: CodeQL alerts, Fix: Dependencies, Fix: Secrets (`fix-codeql.md`, `fix-dependencies.md`, `fix-secrets.md`)](.github/workflows/fix-codeql.md): Remediates vulnerabilities and alerts via stacked PRs.
- [Fix: Docs (`fix-docs.md`)](.github/workflows/fix-docs.md): Semantically evaluates PR diffs against documentation criteria (public APIs, schemas, architecture) and authors missing guides via stacked PRs.
- [Fix: Copilot review comments (`fix-review-comments.md`)](.github/workflows/fix-review-comments.md): Dispatched with every open Copilot review comment once the gates pass. Applies or skips each one (with a reason) in a single stacked PR (`review-remediation`); the relay re-checks every gate and answers each Copilot thread.

### 3. Applications (`apps/`)

The repository separates the framework from the projects it guards:

| Path | Contents |
| :--- | :--- |
| `apps/<app>/` | One self-contained project per folder: its own manifest, lockfile, sources, tests, build and test config, and local guides. Gate support varies by stack and layout. |
| `.github/`, `docs/`, `tests/workflows/` | The ForgeFlow framework: workflows, agents, scripts, their documentation and offline tests. |
| Repository root | Framework tooling (`package.json`) and the shared lint configs (`.eslintrc.json`, `.prettierrc`, ignore files) that Super-Linter applies to every app. |

To put a project under ForgeFlow, add it as a new folder in `apps/` (see [apps/README.md](apps/README.md)). The PR Pipeline runs only for PRs that change something under `apps/`, and the Build and Tests gates run only for the apps a PR changes, from inside each app folder.

Framework commands (repository root, after `npm ci`):

- **Lint**: `npm run lint` (ESLint, Prettier, HTMLHint — the same configs Super-Linter uses in CI); `npm run lint:fix` to auto-fix.
- **Test the factory**: `npm run test:workflows` runs offline checks. See the [scenario guide](docs/factory-scenarios.md) for expected decisions, suite names and hosted checks.

#### Sample application: Ferret Heist (`apps/ferret-heist`)

A standalone, zero-deployment 2D stealth action browser game built for testing the PR gate and autonomous remediation loops. Run these commands from `apps/ferret-heist/` after `npm ci`:

- **Run Directly**: Open `apps/ferret-heist/index.html` in any browser, or run `npm run dev` / `npm run preview`.
- **Verify Build**: `npm run build` (builds bundled assets into `apps/ferret-heist/dist/`).
- **Execute Tests & Coverage**: `npm test` or `npm run test:cov` (Vitest; see `quality.coverage-threshold` in `FACTORY.md`).
- **Chaos Testing**:
  - Break a test in `apps/ferret-heist/tests/ferret.test.js` to trigger the **Fix: Tests** loop.
  - Introduce lint formatting issues in `apps/ferret-heist/` to trigger the **Fix: Lint & format** loop.
  - Break compilation or syntax to trigger the **Gate: Build** loop.
