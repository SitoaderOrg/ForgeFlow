# Step 1: PR Metadata Gate

The Metadata gate checks the two things a reviewer cannot skip: that agent and approved work belongs to a current approved issue, and that the PR is small enough to review. It uses no AI and has no automatic fixer. Everything else about the description is guidance in the [PR template](../.github/pull_request_template.md), not a gate.

---

## Architecture Overview

```mermaid
flowchart TD
    PR[PR Created / Synchronized] --> Pipeline[PR Orchestrator Pipeline\n.github/workflows/pr-pipeline.yml]
    Pipeline --> Gate[Gate: PR metadata\n.github/workflows/gate-metadata.yml]
    Gate -->|✅ Issue link and size OK| Pass[gate/metadata: success\nOther gates run in parallel]
    Gate -->|❌ Missing link or over budget| Fail[metadata-failed\ngate/metadata: failure]
    Fail --> Author([Author links the issue, splits the PR or gets an exception, then rechecks])
```

---

## Gate: PR metadata (`.github/workflows/gate-metadata.yml`)

The gate runs in parallel with the other engineering checks and loads the
validated `factory/FACTORY.md` from the default branch, not the PR. If the PR
changes while the check runs, the result cannot certify the new revision.
Re-run the gate on the current PR.

- **Scope**: The automatic PR pipeline runs for changes touching `apps/`, including mixed PRs.
- **Approved issue**: GitHub closing links (e.g. `Closes #42`) decide which issue a PR implements. A Copilot PR, detected by its bot author or a same-repository `copilot_work_started` event, must close exactly one issue whose approval is current, unblocked and whose prerequisites have merged. A human PR that closes an approved issue gets the same check; a human PR without a contract passes. Incidental mentions do not count.
- **Review budget**: See [Reviewability](#reviewability) below. Changes to factory policy also need an independent human approval on the current commit.
- **Not checked**: Title format, commit messages, branch names and description sections. The coding agent is still asked to follow Conventional Commits and the PR template, and the [acceptance check](intent-to-acceptance.md#verification-and-recovery) produces the verified evidence and review guide for approved work.
- **On failure**: The gate records `gate/metadata: failure` and `metadata-failed`, writes a summary table to the job summary and fails the job. The other gates still run in parallel, so their findings are reported in the same run. No repair is dispatched: only the author or a maintainer can link the right issue, split the PR or grant an exception.

### Reviewability

The numbers below illustrate the shipped `reviewability` settings in
[FACTORY.md](../factory/FACTORY.md). The gate uses `preferred-lines` for the small
change target, `justification-above` for splitting and
`approval-above` for independent human exceptions.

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
description-only fix. A push requires fresh approval.
