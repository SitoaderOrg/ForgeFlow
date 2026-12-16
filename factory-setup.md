# ForgeFlow factory setup

Use this guide to configure GitHub, Copilot, and local tooling for ForgeFlow. To add a workflow to an already configured repository, see [Create a workflow](docs/agentic-workflows-compilation.md#create-a-workflow).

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

For issue intake and delivery, follow [ForgeFlow setup](docs/intent-to-acceptance.md#setup) to provision [managed labels](docs/intent-to-acceptance.md#repository-labels), enable Copilot coding agent and code review, and configure the assignment token. These are separate from the inference permissions below.

All `gh-aw` workflows use GitHub Copilot as their default reasoning engine via GitHub Actions permissions:
- Ensure the repository belongs to an organization or account with an active **GitHub Copilot** subscription (Copilot Business, Enterprise, or Pro).
- Workflows declare `permissions: copilot-requests: write`, which authorizes the workflow to use Copilot inference without requiring personal API keys or third-party secrets.
- Agents read their model from the `GH_AW_AGENT_MODEL` repository variable (fallback `gpt-4.1`). It must be a model enabled for the organization's Copilot inference — the available list is written to `sandbox/firewall/logs/api-proxy-logs/models.json` in every agent run's `agent` artifact. Avoid `auto` (it can resolve to models that reject Copilot CLI tools). Switch models (e.g. when one hits its rate limit / `429 Too Many Requests`) by updating the variable — no recompilation needed. Observed with gh-aw v0.89.21 / Copilot CLI 1.0.87: `gpt-4.1` works; `auto` (→ `gpt-5.6-luna-utility`) and `gpt-4o` fail with `Unsupported Responses custom tool`, and `gpt-5.3-codex` fails after its first edit with `Invalid 'input[n].id' ... Expected an ID that begins with 'fc'`.

---

## 4. Factory policy, GitHub Actions secrets and variables

Install root dependencies with `npm ci` and run `npm run factory:check`.
Review [the factory policy](factory/FACTORY.md) before activation: trusted authors may start
billable coding sessions by publishing complete issues. Create the mapped
labels and configure [assignment and merge requirements](docs/intent-to-acceptance.md#setup)
separately. The old `COVERAGE_THRESHOLD` and `MAX_REMEDIATION_ATTEMPTS` repository
variables no longer override `quality.coverage-threshold` or `remediation.max-attempts`.

Navigate to **Settings → Secrets and variables → Actions**:

### Variables (Repository Variables)
- `GH_AW_AGENT_MODEL`: (Default: `gpt-4.1`) Copilot model used by all remediation agents (e.g. `gpt-5.3-codex`, `gpt-4.1`).
- `PIPELINE_WAIT_MINUTES`: (Default: `30`) How long the remediation relay waits for a running pipeline before re-checking gates.
- `REVIEW_WAIT_MINUTES`: (Default: `15`, max `30`) How long `review-request.yml` waits for each requested Copilot review (the first and each confirmation) before leaving the hand-over to the watchdog. It checks every 20 seconds and stops as soon as the review arrives, so the full wait is only billed when no review comes.
- `STALE_VERDICT_MINUTES`: (Default: `30`) How long `pr-quality` may stay pending (with no pipeline or relay running) before the watchdog re-evaluates it.
- `PR_BOT_CLIENT_ID`: *(Recommended)* Client ID of the GitHub App used for bot pushes (autofix commits and stacked-PR merges). Set it with `PR_BOT_PRIVATE_KEY`.

### Secrets (Repository Secrets)
- `COPILOT_ASSIGNMENT_TOKEN`: Required for native issue assignment and one follow-up correction request. Use a repository-scoped user token for an eligible Copilot user, not an installation token. See [setup and permissions](docs/intent-to-acceptance.md#setup).
- `PR_BOT_PRIVATE_KEY`: *(Recommended)* Private key of that GitHub App. The App needs **Contents: Read and write** and **Pull requests: Read and write** and is installed on this repository only. Without it, every bot push also leaves an approval-held "Action required" run, because PR events created with `GITHUB_TOKEN` are held for approval (see [GitHub App for bot pushes](docs/remediation-chaining.md#recommended-github-app-for-bot-pushes)).
- `GH_AW_CI_TRIGGER_TOKEN`: *(Not recommended)* The framework chains every gate → agent → relay → pipeline hop with `workflow_dispatch` (see [Remediation Chaining](docs/remediation-chaining.md)). A PAT here would also make agent-created stacked PRs start `pull_request` runs, which only adds noise.

---

## 5. Branch ruleset for `main`

ForgeFlow publishes results. GitHub blocks a merge only when the applicable rules require them.

**Before activation**, deploy the workflows to `main` and run the [live pilot](docs/intent-to-acceptance.md#first-live-pilot). Confirm all three statuses appear on the latest app PR commit. Also check an ordinary framework-only PR: `pr-scope.yml` (`pull_request`) signals `auto-label.yml` (`workflow_run`), which verifies the diff and posts all three statuses as successful with a not-applicable explanation. Keep both workflows enabled. Forks may need approval for the first run.

1. Open **Settings → Rules → Rulesets**. Edit the existing `main` branch ruleset or choose **New ruleset → New branch ruleset** and name it `ForgeFlow main`.
2. Under **Target branches → Add target**, choose **Include default branch** if `main` is the default, otherwise include the exact pattern `main`. Leave the **Bypass list** empty. Do not target feature branches: stacked repairs merge into those branches, not `main`.
3. Enable **Require a pull request before merging**. Set **Required approvals** to at least **1**. Enable **Dismiss stale pull request approvals when new commits are pushed**, **Require approval of the most recent reviewable push** and **Require conversation resolution before merging**. Copilot review does not replace human approval.
4. Enable **Require status checks to pass**. Use **Add checks** for each name below and select **GitHub Actions** as the source, not **Any source**. If a check or its source is missing, confirm the deployed workflow has posted it recently before activating the rule.

   | Required status | What must finish |
   | --- | --- |
   | `pr-quality` | Metadata, lint, build, tests and docs |
   | `gate/acceptance` | Current Copilot review and applicable acceptance criteria |
   | `gate/security` | Final CodeQL comparison and applicable dependency review |

5. Enable **Require branches to be up to date before merging**, **Block force pushes** and **Restrict deletions**. Leave **Do not require status checks on creation** unchecked.
6. Set **Enforcement status** to **Active** and click **Create** or **Save changes**.

**Verify** with `node .github/scripts/readiness.cjs` from the repository root. Look for `Ready` on all three required statuses and the human approval rule. Check the source and bypass list manually. On an app PR, confirm GitHub still blocks merging after acceptance while `gate/security` is pending, and requires human approval even after all three pass.

Require the three statuses, not individual jobs or a successful CodeQL upload. **Require code scanning results** is a [separate rule](https://docs.github.com/en/code-security/concepts/code-scanning/merge-protection) and does not change the [PR check threshold](#static-analysis--secret-protection). Do not add it as a substitute: it can block framework-only PRs that intentionally skip app analysis.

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
