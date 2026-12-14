# Prerequisites & Configuration Guide

To ensure all gates, GitHub Actions, and autonomous `gh-aw` remediation loops run smoothly without unexpected errors or fallback issues, verify the following configurations in your repository.

---

## 1. GitHub Actions Permissions (Critical)

Navigate to **Settings → Actions → General**:

### A. Workflow Permissions
- Select: **Read and write permissions**
- Check: **Allow GitHub Actions to create and approve pull requests**
  > **Why**: Without this setting, remediation agents (`fix-tests`, `fix-docs`, `fix-codeql`, etc.) cannot open stacked remediation pull requests. Instead, they fall back to creating issues with the diff preview.

---

## 2. GitHub Code Security & Analysis

Navigate to **Settings → Advanced Security** (formerly **Code security and analysis**):

### Dependency Management
- **Dependency Graph**: Enabled
- **Automatic dependency submission**: Enabled
  > **Why**: Detects build-time and dynamic dependencies resolved during compilation, ensuring complete coverage for the Dependency Review gate.
- **Dependabot alerts**: Enabled
  > **Why**: Powers the vulnerability database checked by `gate-security.yml` (Dependency Review) during PR checks.
- **Dependabot malware alerts**: Enabled
  > **Why**: Flags malicious packages and software supply-chain compromises.
- **Dependabot security updates**: Enabled (optional)
  > **How it works alongside our flow**: Dependabot patches *existing* dependencies on `main` over time, while our `fix-dependencies.md` autonomously intercepts and patches vulnerable packages *inside the active PR diff* before they reach `main`. They are fully complementary with zero conflicts.

### Static Analysis & Secret Protection
- **CodeQL analysis**: Advanced setup only, provided by `.github/workflows/scan-codeql.yml`. Keep **Default setup disabled** (or switch it to Advanced).
  > **Why**: `gate-security.yml` calls the advanced setup only after acceptance. Pushes to `main` and weekly scans maintain the baseline. Default setup would start a separate early scan and reject advanced uploads.
- **Code scanning results → CodeQL**: Keep GitHub's default security alert threshold. New **High** and **Critical** alerts fail the PR check. Medium and Low alerts remain visible but do not fail it on their own.
  > **Optional:** Repository administrators can [adjust which severities fail the check](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-code-scanning-alerts/triage-alerts-in-pull-requests#managing-severity-levels-for-check-failures) in GitHub settings. ForgeFlow follows the native verdict, including any existing override. It no longer reads `CODEQL_MIN_SECURITY_SEVERITY`. Dependency Review has its own threshold.
- **Copilot Autofix for CodeQL**: Enabled (optional but recommended)
  > **Why**: Generates AI-powered code fix suggestions on CodeQL alerts, which `fix-codeql.md` directly inspects and leverages to assemble defensive patches in stacked remediation PRs.
- **Secret scanning**: Enabled
- **Push protection**: Enabled
  > **Why**: Prevents secret leaks and feeds detections to `fix-secrets.md`.

---

## 3. GitHub Copilot & AI Access

For issue intake and delivery, follow [ForgeFlow setup](docs/intent-to-acceptance.md#setup) to create the four lifecycle labels, enable Copilot coding agent and code review, and configure the assignment token. These are separate from the inference permissions below.

All `gh-aw` workflows use GitHub Copilot as their default reasoning engine via GitHub Actions permissions:
- Ensure the repository belongs to an organization or account with an active **GitHub Copilot** subscription (Copilot Business, Enterprise, or Pro).
- Workflows declare `permissions: copilot-requests: write`, which authorizes the workflow to use Copilot inference without requiring personal API keys or third-party secrets.
- Agents read their model from the `GH_AW_AGENT_MODEL` repository variable (fallback `gpt-4.1`). It must be a model enabled for the organization's Copilot inference — the available list is written to `sandbox/firewall/logs/api-proxy-logs/models.json` in every agent run's `agent` artifact. Avoid `auto` (it can resolve to models that reject Copilot CLI tools). Switch models (e.g. when one hits its rate limit / `429 Too Many Requests`) by updating the variable — no recompilation needed. Observed with gh-aw v0.89.21 / Copilot CLI 1.0.87: `gpt-4.1` works; `auto` (→ `gpt-5.6-luna-utility`) and `gpt-4o` fail with `Unsupported Responses custom tool`, and `gpt-5.3-codex` fails after its first edit with `Invalid 'input[n].id' ... Expected an ID that begins with 'fc'`.

---

## 4. Factory policy, GitHub Actions secrets and variables

Install root dependencies with `npm ci` and run `npm run factory:check`.
Review [FACTORY.md](FACTORY.md) before activation: trusted authors may start
billable coding sessions by publishing complete issues. Create the mapped
labels and configure [assignment and merge requirements](docs/intent-to-acceptance.md#setup)
separately. The old `COVERAGE_THRESHOLD` and `MAX_REMEDIATION_ATTEMPTS` repository
variables no longer override `quality.coverage-threshold` or `remediation.max-attempts`.

Navigate to **Settings → Secrets and variables → Actions**:

### Variables (Repository Variables)
- `GH_AW_AGENT_MODEL`: (Default: `gpt-4.1`) Copilot model used by all remediation agents (e.g. `gpt-5.3-codex`, `gpt-4.1`).
- `PIPELINE_WAIT_MINUTES`: (Default: `30`) How long the remediation relay waits for a running pipeline before re-checking gates.
- `REVIEW_WAIT_MINUTES`: (Default: `15`, max `30`) How long `review-request.yml` waits for the first Copilot review before leaving the hand-over to the watchdog. It checks every 20 seconds and stops as soon as the review arrives, so the full wait is only billed when no review comes.
- `STALE_VERDICT_MINUTES`: (Default: `30`) How long `pr-quality` may stay pending (with no pipeline or relay running) before the watchdog re-evaluates it.
- `PR_BOT_CLIENT_ID`: *(Recommended)* Client ID of the GitHub App used for bot pushes (autofix commits and stacked-PR merges). Set it with `PR_BOT_PRIVATE_KEY`.

### Secrets (Repository Secrets)
- `COPILOT_ASSIGNMENT_TOKEN`: Required for native issue assignment and one follow-up correction request. Use a repository-scoped user token for an eligible Copilot user, not an installation token. See [setup and permissions](docs/intent-to-acceptance.md#setup).
- `PR_BOT_PRIVATE_KEY`: *(Recommended)* Private key of that GitHub App. The App needs **Contents: Read and write** and **Pull requests: Read and write** and is installed on this repository only. Without it, every bot push also leaves an approval-held "Action required" run, because PR events created with `GITHUB_TOKEN` are held for approval (see [GitHub App for bot pushes](docs/remediation-chaining.md#recommended-github-app-for-bot-pushes)).
- `GH_AW_CI_TRIGGER_TOKEN`: *(Not recommended)* The framework chains every gate → agent → relay → pipeline hop with `workflow_dispatch` (see [Remediation Chaining](docs/remediation-chaining.md)). A PAT here would also make agent-created stacked PRs start `pull_request` runs, which only adds noise.

---

## 5. Branch Protection for `main` (Recommended)

GitHub does not block merging on failed checks by default: without a ruleset, a red pipeline is only a warning and the PR can still be merged.

Navigate to **Settings → Rules → Rulesets** (or **Settings → Branches**) and target `main`:

- **Enforcement status**: **Active**, with an empty **Bypass list** (otherwise admins still get "Merge without waiting for requirements")
- **Require status checks to pass**: after the [live pilot](docs/intent-to-acceptance.md#first-live-pilot), require `pr-quality`, `gate/acceptance` and **`gate/security`** with source **GitHub Actions**. Do not rely on the old two-status rule: it allows merge before security completes.
  - Check: **Require branches to be up to date before merging**
  - Leave **Do not require status checks on creation** unchecked
  - Require these commit statuses, not the individual stage jobs. They cover engineering, product behavior and final security respectively. A successful CodeQL upload alone is not a verdict.
  - `pr-quality` is always posted with the workflow `GITHUB_TOKEN`, so pinning the source to **GitHub Actions** prevents another app or token from spoofing it. If the name does not appear in the search, type it exactly and add it.
  - Keep `pr-scope.yml` and `auto-label.yml` enabled. Allow `pull_request` and `workflow_run`; no `pull_request_target` exception is needed. The first run signals an update to a PR targeting `main`. The second uses only trusted default-branch code, verifies the repository, branch and SHA, and checks the complete file list including rename sources. It reports all three application statuses as not applicable only on ordinary framework-only PRs. Forks may need approval for the first run. Verify both runs before requiring statuses globally.
- **Require code scanning results** is a separate native rule, not the check threshold. If enabled for CodeQL, verify its coverage on framework-only PRs first: ForgeFlow does not upload app analysis for those PRs and GitHub can block on missing results.
- **Require a pull request before merging**: at least 1 approval
  - Check: **Dismiss stale pull request approvals when new commits are pushed**
  - Check: **Require approval of the most recent reviewable push**
- **Require conversation resolution before merging**
- **Block force pushes** and **Restrict deletions**

---

## 6. Local Developer Tooling

When developing and compiling workflows locally:

1. **GitHub CLI (`gh`)**:
   ```bash
   gh --version # Ensure gh v2.40+ is installed
   ```
2. **`gh-aw` Extension**: Match the compiler pinned in CI. If another version is already installed, add `--force` to the install command to replace it.
   ```bash
   gh extension install github/gh-aw --pin v0.89.21
   gh aw version
   ```
3. **Compilation Command**:
   Whenever modifying workflow Markdown, including shared imports, recompile lockfiles before committing:
   ```bash
   gh aw compile --validate --no-check-update
   ```

---

## 7. Checklist Summary

| Area | Setting | Path in GitHub UI | Required For |
| :--- | :--- | :--- | :--- |
| **Actions** | Read and write permissions | Settings → Actions → General | Auto-merging & labeling PRs |
| **Actions** | Allow Actions to create & approve PRs | Settings → Actions → General | Stacked remediation PRs |
| **Actions** | `PR_BOT_CLIENT_ID` variable + `PR_BOT_PRIVATE_KEY` secret (GitHub App) | Settings → Secrets and variables → Actions | No "Action required" runs after bot pushes (recommended) |
| **Branches** | Require `pr-quality` status (source: GitHub Actions) + "Require branches to be up to date before merging" on `main`, enforcement Active, empty bypass list | Settings → Rules → Rulesets (or Branches) | No merge on a failed, pending, stale or conflicting verdict (recommended) |
| **Branches** | Require PR + 1 approval, dismiss stale approvals, require approval of the most recent push on `main` | Settings → Rules → Rulesets (or Branches) | Human approval of the merged commit (optional) |
| **Branches** | Require conversation resolution, block force pushes & deletions on `main` | Settings → Rules → Rulesets (or Branches) | Protected `main` (optional) |
| **Security** | Dependency graph & alerts | Settings → Code security | Gate: Security (Dependency Review) |
| **Security** | Automatic dependency submission | Settings → Code security | Build-time dependency detection |
| **Security** | Dependabot alerts & malware alerts | Settings → Code security | Vulnerability detection database |
| **Security** | Secret scanning & push protection | Settings → Code security | Blocks secrets at `git push`; `fix-secrets.md` (manual run) |
| **Security** | CodeQL default setup **disabled** (advanced setup via `scan-codeql.yml`) | Settings → Code security | Gate: Security (CodeQL) |
| **Security** | Copilot Autofix for CodeQL | Settings → Code security | AI fix suggestions for SAST alerts |
| **AI / Copilot** | Copilot license & access | Organization / User Settings | Agentic reasoning & remediation |
| **AI / Copilot** | Copilot code review enabled for the repository | Organization / Repository Copilot settings | Copilot review + Fix: Copilot review comments |
| **AI / Copilot** | Optional: *Allow Copilot to approve pull requests* on; keep *Allow Copilot approvals to count toward merge requirements* off (or also require a human approval) | Repository Copilot code review settings → Auto-approval | Copilot confirmation review approves the final commit without replacing the human final approval |
| **Workflows** | `allowed-base-branches: ["*"]` | `.github/workflows/*.md` | Stacked PR target branching |
