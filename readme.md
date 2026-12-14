# ForgeFlow

**Build, inspect, repair, review.**

ForgeFlow turns product intent into a GitHub issue, hands approved work to the native Copilot coding agent, and checks the delivered behavior against that issue before human merge.

### From intent to acceptance

[FACTORY.md](FACTORY.md) defines the operating mode, intake, delegation, lifecycle labels, quality limits and repair budget. Validate it with `npm ci` and `npm run factory:check`. The checked-in mode is **autonomous**: publishing or editing an eligible issue can start a Copilot coding session. Human merge remains separate.

Start with `/forge-onboard` to check repository readiness without changing settings. For a new application, use `/forge-onboard apps/<app>` to [prepare its documentation and check factory compatibility](apps/README.md#onboard-an-existing-app).

1. **Describe the outcome.** Use `/forge` in a skill-enabled Copilot client, or open a feature or bug issue directly. The skill gathers relevant app context and available product decisions, challenges ambiguity and drafts one or more issues for approval.
2. **Review the contract.** One triage assessment checks completeness, duplicates, impact, complexity and risk. Policy can authorize trusted, well-scoped work for one `apps/<app>` path, including explicitly allowed medium risk or size. Otherwise resolve questions, plan smaller slices or ask a maintainer to clear blockers and apply the authorization label.
3. **Delegate.** A deterministic Action records approval, waits for [native prerequisites](docs/intent-to-acceptance.md#dependencies-and-assignment) to merge and adds Copilot without replacing other assignees. Copilot implements the change and links the issue with `Closes #N`.
4. **Verify.** Application PRs run engineering checks and a [reviewability budget](docs/metadata.md#reviewability). An independent agent checks approved criteria, scope, maintainability and the final review guide. Require **both** `pr-quality` and `gate/acceptance` before human approval.

See [setup, issue format, evidence and recovery](docs/intent-to-acceptance.md). Use `/forge-insights` for an on-demand review of delivery times, recurring mismatches and missing evidence. No separate cloud automation or mandatory spec document is needed.

### End-to-End PR Quality Flow

1. **Gate: PR metadata**: Validates PR metadata, templates, and branch rules. All six gates (1–6) run in parallel after a deterministic `eslint --fix`/`prettier --write` autofix (proposed as a stacked PR and auto-merged, like every automated change), so every failure is found in the first run.
2. **Linters & Static Formatters**: Prettier, ESLint, Stylelint, `gofmt` (runs standard linters).
3. **Polyglot Build Verification**: Verifies compilation and build artifacts across ecosystems (TypeScript, Go, Rust, Java, .NET) for every app under `apps/` that the PR changes.
4. **Automated Testing & Coverage**: Executes each changed app's test runner with diff-scoped coverage (configurable threshold, defaulting to 80%).
5. **GitHub Security & Quality**: Native CodeQL static analysis (SARIF findings gated by security severity), Dependency Review, and GitHub Secret Protection (secret scanning and push protection).
6. **Documentation Drift Verification**: Detects when application code changes without documentation and hands the semantic decision to the documentation agent.
7. **Autonomous `gh-aw` Remediation Loops**: Failing gates dispatch the matching agent with the concrete findings (bounded attempts); agents propose stacked PRs or metadata fixes but never mark a gate as passed (see [Remediation Chaining](docs/remediation-chaining.md)).
8. **Automated Consolidation & Per-Gate Recheck**: The remediation relay squashes each stacked PR into the feature branch with a full audit trail. While other repairs are still in flight, it re-checks only the gate that was repaired, carrying the other gates' `gate/<id>` results over. A gate still failing after its repair fails `pr-quality`. The last repair on top of passing gates, and every Copilot review fix, goes straight to one full run of all gates together, which confirms the combined fixes.
9. **Semantic Review**: Once the `pr-quality` status is green, GitHub Copilot reviews the PR; the review-comments fixer addresses all of its comments at once in one stacked PR (one automatic round, every gate re-checked, each Copilot thread answered), and, if every comment was applied, Copilot confirms the final commit with one more review.
10. **Acceptance & Human Merge**: `gate/acceptance` checks the approved issue independently of engineering quality. A demonstrated mismatch can trigger one correction request on a Copilot PR. Only stacked remediation PRs are merged automatically into the feature branch; a maintainer approves and merges the parent.

### What to review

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
- **Gate: Security (`gate-security.yml`)**: CodeQL (via `scan-codeql.yml`) and Dependency Review (reusable; also `workflow_dispatch`).
- **Scan: CodeQL (`scan-codeql.yml`)**: The repository's only CodeQL configuration (GitHub's default setup stays disabled). Analyzes the PR head for the security gate and uploads the results to the PR; also scans `main` on push and weekly.
- **Gate: Docs drift (`gate-docs.yml`)**: Fails when application code under `apps/` changes without Markdown documentation in that app, unless the doc agent recorded `docs-not-required` (reusable; also `workflow_dispatch`).
- **PR scope / Auto Label**: `pr-scope.yml` signals updates targeting `main` without a checkout or token permissions. `auto-label.yml` runs on the default branch, verifies the current PR, adds path labels without removing manual labels, and reports application checks as not applicable only for verified framework-only work without an implementation contract.
- **Review: request (`review-request.yml`)**: Requests a Copilot code review (once when the gates pass, once more to confirm the review fixes), waits a few minutes to hand the first review's comments to the fixer, and posts consolidated audit summaries (reusable; also `workflow_dispatch`).
- **Review: Copilot intake (`review-intake.yml`)**: When Copilot submits a review, hands all of its open comments to the review-comments fixer in one batch (see [Copilot review comments](docs/remediation-chaining.md#copilot-review-comments)).
- **Relay: merge stacked fixes (`relay.yml`)**: Dispatched by every agent when it finishes; merges remediation PRs into the feature branch and re-runs only the repaired gate on the new commit (all gates together for the last repair or a review fix). A stacked PR that conflicts with the feature branch is superseded and regenerated once on the current head.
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
- **Fix: PR metadata (`fix-metadata.md`)**: Dispatched by the PR metadata gate (`needs-metadata`). Summarizes broad diffs into clean, template-compliant PR descriptions and Conventional Commit titles when missing.
- **Fix: Lint & format (`fix-lint.md`)**: Dispatched by the lint gate (`lint-failed`) with the per-linter Super-Linter output. Automatically formats and resolves linter errors and opens a stacked PR (`lint-remediation`) that is auto-merged into the PR branch.
- **Fix: Tests (`fix-tests.md`)**: Dispatched by the test gate (`test-required`) with failing tests and coverage. Drafts missing unit tests and boundary cases in a stacked PR.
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
- **Test the CI/CD workflows**: `npm run test:workflows` (offline scenario tests for the pipeline, gates, relay and agents; see [Testing the workflows](docs/remediation-chaining.md#testing-the-workflows)).

#### Sample application: Ferret Heist (`apps/ferret-heist`)

A standalone, zero-deployment 2D stealth action browser game built for testing the PR gate and autonomous remediation loops. Run these commands from `apps/ferret-heist/` after `npm ci`:

- **Run Directly**: Open `apps/ferret-heist/index.html` in any browser, or run `npm run dev` / `npm run preview`.
- **Verify Build**: `npm run build` (builds bundled assets into `apps/ferret-heist/dist/`).
- **Execute Tests & Coverage**: `npm test` or `npm run test:cov` (Vitest; see `quality.coverage-threshold` in `FACTORY.md`).
- **Chaos Testing**:
  - Break a test in `apps/ferret-heist/tests/ferret.test.js` to trigger the **Fix: Tests** loop.
  - Introduce lint formatting issues in `apps/ferret-heist/` to trigger the **Fix: Lint & format** loop.
  - Break compilation or syntax to trigger the **Gate: Build** loop.
