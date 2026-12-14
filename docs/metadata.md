# Step 1: PR Metadata Validation & Autonomous Metadata Fixer

This step implements a fail-fast pre-flight check combined with an autonomous AI remediation loop for pull request metadata, naming conventions, and template compliance.

---

## Architecture Overview

```mermaid
flowchart TD
    PR[PR Created / Synchronized] --> Pipeline[PR Orchestrator Pipeline\n.github/workflows/pr-pipeline.yml]
    Pipeline --> Gate[Gate: PR metadata\n.github/workflows/gate-metadata.yml]
    
    Gate -->|✅ All Checks Pass| DownstreamCI[gate/metadata: success\nOther gates run in parallel]
    Gate -->|❌ Incomplete Metadata| AddLabel[Apply 'needs-metadata' Label\ngate/metadata: failure]
    
    AddLabel --> Assistant[Autonomous gh-aw Workflow\n.github/workflows/fix-metadata.md]
    Assistant --> Analyze[Inspect git diff & commit history]
    Analyze --> Generate[Draft Conventional Title &\nFill .github/pull_request_template.md]
    Generate --> SafeOutputs[Update flagged fields and post an explanation]
    SafeOutputs --> Recheck([Passing gate recheck removes needs-metadata])
```

---

## 1. Gate: PR metadata (`.github/workflows/gate-metadata.yml`)

The gate runs in parallel with the other engineering checks. It loads
`conventions` from the default branch's validated `FACTORY.md`, not the PR.
Assignment uses the same settings to generate Copilot's instructions.
If the PR metadata changes while the check runs, the result cannot certify the
new revision. Re-run the gate on the current PR.

- **Scope**: The automatic PR pipeline runs for changes touching `apps/`, including mixed PRs. The metadata check itself uses no AI.
- **Pre-Flight Validations**:
  - **Branch**: Use `allowed-prefixes` and a slug, optionally with a worktree owner prefix. `agent-prefixes` are reserved for the coding bot or same-repository PRs with a GitHub `copilot_work_started` event from the Copilot app. A name or assignee alone is not proof.
  - **Commits and title**: `commits.conventional` checks every implementation subject; `conventional-title` independently checks the title (e.g. `docs(app): explain controls`). Incomplete commit lists fail. Only GitHub-verified setup and relay commits are exempt: the first `Initial plan` on an agent PR must have its parent's tree; a stacked merge must match a bot-merged Actions PR into this branch by SHA.
  - **Implementation contract**: `require-linked-issue` checks GitHub closing links and current approval for agent and approved work. Ordinary human PRs without a contract remain supported. `require-acceptance-evidence` checks visible entries such as `AC1: verified movement` for each approved criterion. Independent acceptance evaluates the evidence itself.
  - **Guide**: `require-review-guide` applies the reviewability rules below. Disabling preflight checks does not waive final acceptance.
  - **PR Description**: Verifies that the PR body is not empty (at least 20 characters) and placeholder text has been replaced.
- **Fail-Fast & Triggering Remediation**:
  - If title or description checks fail, it automatically applies the **`needs-metadata`** label to the PR.
  - Generates an actionable markdown summary table in the Actions Job Summary with instructions for the author.
  - Fails the job and records `gate/metadata: failure`; the other gates still run in parallel, so their findings are reported in the same run.

---

### Reviewability

The numbers below illustrate the shipped `reviewability` settings in
[FACTORY.md](../FACTORY.md). The gate uses `preferred-lines` for the small
change and brief-guide limit, `justification-above` for splitting and
`approval-above` for independent human exceptions.

For one non-renamed app README or page under `apps/<app>/docs/` (`.md`,
`.rst` or `.adoc`, at most 200 changed lines), a clear description suffices.
All other application PRs need a `## Review guide` with at least 20 characters
and an exact changed path relative to the repository root. Explain what
changed, where to begin, the main risk and how to check it. The final
acceptance report gives a second reading guide after automated repairs.

The gate counts additions plus deletions across the full PR, reporting code,
tests, documentation, known generated lockfiles, file count and app count.
Only recognized lockfiles are excluded from the handwritten total.

| Handwritten lines | Action |
| --- | --- |
| 0-200 | Small; normal review |
| 201-400 | Medium; normal review |
| 401-800 | Large; split or explain why the change is inseparable in `## Size justification` (at least 20 characters) |
| Over 800 | Excessive; split or provide the justification and an independent human exception |

For an exception, someone other than the PR author with write access must
approve the current head via GitHub review with `ForgeFlow: allow large PR`
on its own line in the review body. A comment, bot approval or earlier SHA
does not count. Force **PR Pipeline** on the PR head after a review or
description-only fix. A push requires fresh approval. The metadata fixer
can draft the guide but cannot grant an exception or invent a justification.

## 2. Autonomous `gh-aw` Assistant (`.github/workflows/fix-metadata.md`)

When a developer submits a PR with missing context or a non-standard title, this GitHub Agentic Workflow autonomously steps in to remediate it.

- **Trigger**: The gate dispatches the fixer for title or description findings, subject to the repair budget. It cannot rename a branch, rewrite commits, authorize an issue or supply missing AC evidence.
- **Semantic Code Understanding**:
  - Uses `gh pr diff` and `gh pr view` via pre-authenticated `gh-proxy` to read code changes, modified files, and commit logs.
  - Uses `.github/pull_request_template.md` as its strict layout contract.
- **Autonomous Resolution**:
  - Drafts an accurate Conventional Commit title matching the actual changes.
  - Fills in the PR template sections: **Summary**, **Type of Change**, **Linked Issues**, and **Verification**.
- **Safe Outputs Execution**:
  - `update-pull-request`: Atomically updates the PR title and description.
  - `add-comment`: Adds a transparent comment explaining the generated metadata and inviting the author to review.
  - The gate removes `needs-metadata` on recheck, not the fixer.
