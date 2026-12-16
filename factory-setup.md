# ForgeFlow factory setup

This guide assumes the [ForgeFlow files, including generated workflow lockfiles, are on the destination repository's default branch](docs/intent-to-acceptance.md#setup). Configure GitHub Actions and code security below, then [configure Copilot access](#configure-access), [provision labels](#register-labels), and [add your first app](#add-an-app). To author a new workflow, see [Create a workflow](docs/agentic-workflows-compilation.md#create-a-workflow).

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

### Configure access

| What the factory does | What to enable in the new repository |
| :--- | :--- |
| Triage issues, assess PRs, and run fixers | Allow Copilot inference for GitHub Actions under your account or organization plan. The agent workflows declare `copilot-requests: write`; no personal API key is needed for inference. |
| Assign an approved issue to Copilot | Enable **Copilot cloud agent** (coding agent) for this repository. The account used for assignment needs Copilot access and repository write access. Configure its user token below. |
| Request a PR review | Enable **Copilot code review** for the repository under the applicable Copilot policy. Confirm Copilot is available as a reviewer on a ready-for-review PR. This is separate from issue assignment and from human merge approval. |
| Push stacked repairs under a bot identity (optional) | The relay works with `GITHUB_TOKEN` by default. To use native push-triggered rechecks, install a dedicated GitHub App on this repository only. Grant **Contents** and **Pull requests** read/write; set `PR_BOT_CLIENT_ID` and `PR_BOT_PRIVATE_KEY` as described below. This App does not replace the assignment token. |

**Set the assignment secret.** ForgeFlow uses it to assign an issue and, if acceptance finds a mismatch, to request one correction. GitHub's [assignment API](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api#using-the-issues-api) needs a **user** token, not `GITHUB_TOKEN` or a GitHub App installation token.

1. In your personal **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, generate a token. Choose the destination repository's owner, select **Only select repositories**, and select only the new repository.
2. Grant **Metadata: read** and **Actions, Contents, Issues, Pull requests: read and write**. Set an expiration, arrange rotation, and obtain organization approval if required.
3. In the destination repository, open **Settings → Secrets and variables → Actions → Secrets → New repository secret** and save it as `COPILOT_ASSIGNMENT_TOKEN`. Do not put its value in a variable, issue, workflow, or commit.

**Verify access.** On a fresh checkout, run `npm ci` from the repository root to install the factory tools. Then run `node .github/scripts/readiness.cjs` with `gh` signed in. It validates the local policy and checks the secret **name** and Copilot assignability for the signed-in `gh` user, not whether the stored token is valid. For organization secrets, verify separately that the repository is granted access. Once the labels and app are in place, use the [first live pilot](docs/intent-to-acceptance.md#first-live-pilot) to confirm actual assignment and review.

**Model selection.** Agents read their model from `GH_AW_AGENT_MODEL` (fallback `gpt-4.1`). Use a model enabled for your organization's Copilot inference; the available list is in `sandbox/firewall/logs/api-proxy-logs/models.json` in each run's `agent` artifact. To switch after a `429 Too Many Requests`, update the variable without recompiling. Avoid `auto`: with gh-aw v0.89.21 / Copilot CLI 1.0.87, `gpt-4.1` worked, but `auto` (resolving to `gpt-5.6-luna-utility`) and `gpt-4o` failed with `Unsupported Responses custom tool`. `gpt-5.3-codex` failed after its first edit with `Invalid 'input[n].id' ... Expected an ID that begins with 'fc'`.

---

## 4. Factory policy, GitHub Actions secrets and variables

When editing the policy, use `npm run factory:check` for a local check without contacting GitHub.
Review [the factory policy](factory/FACTORY.md) before activation: trusted authors may start
billable coding sessions by publishing complete issues. The old `COVERAGE_THRESHOLD` and `MAX_REMEDIATION_ATTEMPTS` repository
variables no longer override `quality.coverage-threshold` or `remediation.max-attempts`.

Navigate to **Settings → Secrets and variables → Actions**:

### Variables (Repository Variables)
- `GH_AW_AGENT_MODEL`: (Default: `gpt-4.1`) Copilot model used by all remediation agents (e.g. `gpt-5.3-codex`, `gpt-4.1`).
- `PIPELINE_WAIT_MINUTES`: (Default: `30`) How long the remediation relay waits for a running pipeline before re-checking gates.
- `REVIEW_WAIT_MINUTES`: (Default: `15`, max `30`) How long `review-request.yml` waits for each requested Copilot review (the first and each confirmation) before leaving the hand-over to the watchdog. It checks every 20 seconds and stops as soon as the review arrives, so the full wait is only billed when no review comes.
- `STALE_VERDICT_MINUTES`: (Default: `30`) How long `pr-quality` may stay pending (with no pipeline or relay running) before the watchdog re-evaluates it.
- `PR_BOT_CLIENT_ID`: **Required if using the GitHub App for bot pushes; otherwise leave unset.** Use the App's client ID, not its App ID.

### Secrets (Repository Secrets)
- `COPILOT_ASSIGNMENT_TOKEN`: **Required for assignment.** Use the [user token configured above](#configure-access).
- `PR_BOT_PRIVATE_KEY`: **Required if using the GitHub App for bot pushes; otherwise leave unset.** Store the [App's private key](docs/remediation-chaining.md#recommended-github-app-for-bot-pushes) as a secret and its client ID as the `PR_BOT_CLIENT_ID` variable.
- `GH_AW_CI_TRIGGER_TOKEN`: Leave unset for normal operation. The compilation workflow can use it instead of `GITHUB_TOKEN` for lockfile repairs; ordinary gate-to-agent handoffs use `workflow_dispatch`. Do not reuse the assignment token here.

### Register labels

Run these commands from a **trusted checkout of the destination repository**, after deploying the policy and [label catalog](factory/labels.yml) to the default branch. Sign in with `gh` as someone who can manage issue labels. First confirm the target and preview what will change:

```bash
gh repo view --json nameWithOwner --jq .nameWithOwner
node .github/scripts/labels.cjs
```

The preview prints `OWNER/REPO: preview only` and lists each create, edit, or rename. If the repository and changes are correct, apply them and preview again:

```bash
node .github/scripts/labels.cjs --apply
node .github/scripts/labels.cjs
```

The second preview should report `0 label changes`. The script only renames labels listed under `renamed-from`; it never deletes labels or applies them to issues or PRs. If a sync fails, preview again before retrying. See [repository labels](docs/intent-to-acceptance.md#repository-labels) for how the policy and catalog determine the names.

### Add an app

Put each application in `apps/<app>/`. **There is no app registry** and you don't need a new workflow per app. The root `package.json` belongs to ForgeFlow; keep the app's manifest, lockfile (where applicable), source, tests, and README in the app directory. The gates look for supported manifests **at that directory's root**. For example, put a Node app's `package.json` and `package-lock.json` in `apps/storefront/`, not just in `apps/storefront/src/`.

1. In a Copilot client with repository skills, run `/forge-onboard apps/storefront` (replace `storefront` with your app). Review its findings and proposed app instructions, product guide, and architecture guide. This documents the app; it doesn't enable a runtime or change CI. See the [app onboarding guide](apps/README.md) for what each file should contain.
2. Verify the app locally using its own documented build and test commands from its directory. On the first small **code** PR for the app, inspect the **Build** and **Tests & coverage** logs: they should name the app and show its build and tests actually ran. A skipped step or a README-only PR does not establish that the gates support your stack.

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
| **Actions** | `PR_BOT_CLIENT_ID` variable + `PR_BOT_PRIVATE_KEY` secret | Settings → Secrets and variables → Actions | Both required for GitHub App bot pushes; omit both to use the relay's `GITHUB_TOKEN` fallback |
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
