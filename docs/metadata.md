# Step 1: PR Metadata Validation & Autonomous Metadata Fixer

The Metadata gate checks the PR contract, not whether an author used a particular client or kept every line of the [template](../.github/pull_request_template.md). The fixer can help with the title and description, not supply missing proof.

---

## Architecture Overview

```mermaid
flowchart TD
    PR[PR Created / Synchronized] --> Pipeline[PR Orchestrator Pipeline\n.github/workflows/pr-pipeline.yml]
    Pipeline --> Gate[Gate: PR metadata\n.github/workflows/gate-metadata.yml]
    
    Gate -->|✅ All Checks Pass| DownstreamCI[gate/metadata: success\nOther gates run in parallel]
    Gate -->|❌ Incomplete Metadata| AddLabel[Apply 'metadata-failed' Label\ngate/metadata: failure]
    
    AddLabel --> Assistant[Autonomous gh-aw Workflow\n.github/workflows/fix-metadata.md]
    Assistant --> Analyze[Inspect git diff & commit history]
    Analyze --> Generate[Draft Conventional Title &\nFill .github/pull_request_template.md]
    Generate --> SafeOutputs[Update flagged fields and post an explanation]
    SafeOutputs --> Recheck([Passing gate recheck removes metadata-failed])
```

---

## 1. Gate: PR metadata (`.github/workflows/gate-metadata.yml`)

The gate runs in parallel with the other engineering checks. It loads
`contracts.pull-requests` and `conventions` from the default branch's validated `factory/FACTORY.md`, not the PR.
Assignment uses the same settings to generate Copilot's instructions.
If the PR metadata changes while the check runs, the result cannot certify the
new revision. Re-run the gate on the current PR.

- **Scope**: The automatic PR pipeline runs for changes touching `apps/`, including mixed PRs. The metadata check itself uses no AI.
- **Pre-Flight Validations**:
  - **Branch**: Use `allowed-prefixes` and a slug, optionally with a worktree owner prefix. The same list applies to everyone: `copilot/document-controls` passes the naming check for a human or Copilot. Where agent identity matters, ForgeFlow checks the bot author or a same-repository `copilot_work_started` event from the Copilot app, not the branch name.
  - **Commits and title**: `commits.conventional` checks every implementation subject; `conventional-title` independently checks the title (e.g. `docs(app): explain controls`). Incomplete commit lists fail. Only GitHub-verified setup and relay commits are exempt: the first `Initial plan` on an agent PR must have its parent's tree; a stacked merge must match a bot-merged Actions PR into this branch by SHA.
  - **Implementation contract**: `require-linked-issue` checks GitHub closing links and current approval for agent and approved work. Ordinary human PRs without a contract remain supported. With `require-acceptance-evidence`, put one entry per approved criterion under `## Acceptance evidence`, e.g. `AC1: Pause test passed` or `AC2: Unverified - browser check pending`. Quoted checklists, comments and fenced examples are not evidence. Independent acceptance evaluates what the entries actually prove.
  - **Guide**: `require-review-guide` applies the reviewability rules below. Disabling preflight checks does not waive final acceptance.
  - **PR Description**: The shipped policy requires one `## Summary` with at least 20 characters explaining what changed and why, and one `## Verification` with commands or manual checks and their results. If a check was not run, state what remains unverified and why. Comments, fenced examples, blank sections and placeholders do not count. The gate checks structure, not the truth of the results.
- **Fail-Fast & Triggering Remediation**:
  - Any failed Metadata gate shows `metadata-failed`. Only repairable title or description issues without budget errors are sent to the fixer.
  - On a recognized Copilot implementation draft, the gate reports failures but does not dispatch a second writer. Marking the PR ready for review triggers a fresh pipeline check even on the same commit; if findings remain, the normal fixer can run. Human-authored drafts without a Copilot work event keep their usual behavior.
  - Generates an actionable markdown summary table in the Actions Job Summary with instructions for the author.
  - Fails the job and records `gate/metadata: failure`; the other gates still run in parallel, so their findings are reported in the same run.

---

**Upgrading an existing v1 policy:** Deploy the updated validator and Metadata code to the default branch first. They read legacy `agent-prefixes` as additional allowed names. Then move those entries into `allowed-prefixes` and remove `agent-prefixes` in a separately reviewed policy change. The old validator requires both fields and cannot approve the single-list policy.

### Reviewability

The numbers below illustrate the shipped `reviewability` settings in
[FACTORY.md](../factory/FACTORY.md). The gate uses `preferred-lines` for the small
change and brief-guide limit, `justification-above` for splitting and
`approval-above` for independent human exceptions.

For one non-renamed app README or page under `apps/<app>/docs/` (`.md`,
`.rst` or `.adoc`, at most 200 changed lines), the summary can replace the
separate guide. The other required sections still apply.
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
  - Uses `.github/pull_request_template.md` to structure the description.
- **Autonomous Resolution**:
  - Drafts an accurate Conventional Commit title matching the actual changes.
  - Repairs missing summary, verification or guide text. Preserves closing references, AC evidence, author justifications and limitations. Reports absent results as unverified rather than inferring success from changed tests.
- **Safe Outputs Execution**:
  - `update-pull-request`: Atomically updates the PR title and description.
  - `add-comment`: Adds a transparent comment explaining the generated metadata and inviting the author to review.
  - The gate removes `metadata-failed` on recheck, not the fixer.
