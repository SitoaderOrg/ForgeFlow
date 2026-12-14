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
    Generate --> SafeOutputs[Safe Outputs Execution:\n- Update PR title & description via API\n- Post explanatory comment\n- Remove 'needs-metadata' label]
    SafeOutputs --> Recheck([PR Updated & Metadata gate re-checked alone])
```

---

## 1. Gate: PR metadata (`.github/workflows/gate-metadata.yml`)

The gate acts as the deterministic first line of defense before any expensive parallel test suites, CodeQL scans, or builds execute.

- **Lightweight Execution**: minimal standard GitHub Actions runner minutes, **zero AI tokens** and 
- **Pre-Flight Validations**:
  - **Branch Naming**: Enforces standard prefixes (`feat/*`, `fix/*`, `chore/*`, `docs/*`, `test/*`, `refactor/*`, `ci/*`). Native coding-agent PRs can also use their generated `copilot/*` branch names.
  - **PR Title**: Enforces [Conventional Commits](https://www.conventionalcommits.org/) format (e.g. `feat(scope): description` or `fix: description`).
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

- **Trigger**: Activates automatically when the **`needs-metadata`** label is added to a PR (or manually via `workflow_dispatch`).
- **Semantic Code Understanding**:
  - Uses `gh pr diff` and `gh pr view` via pre-authenticated `gh-proxy` to read code changes, modified files, and commit logs.
  - Uses `.github/pull_request_template.md` as its strict layout contract.
- **Autonomous Resolution**:
  - Drafts an accurate Conventional Commit title matching the actual changes.
  - Fills in the PR template sections: **Summary**, **Type of Change**, **Linked Issues**, and **Verification**.
- **Safe Outputs Execution**:
  - `update-pull-request`: Atomically updates the PR title and description.
  - `add-comment`: Adds a transparent comment explaining the generated metadata and inviting the author to review.
  - `remove-labels`: Removes the `needs-metadata` label to unblock the gate.
