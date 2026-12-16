# What the Docs gate checks

The Docs gate asks whether the affected apps' guides still describe the behavior
of this PR. Editing an unrelated README is not proof; a correct guide need not
be edited just to make the gate pass.

[`gate-docs.yml`](../.github/workflows/gate-docs.yml) checks the complete PR
file list, including both sides of moves. For any app change (including config,
dependencies or docs alone), it requests a read-only
[assessment](../.github/workflows/gate-docs-assessment.md) on the trusted default branch.
The assessor reads the diff and relevant guides at the requested revision. The
gate waits for that specific run and checks its evidence against the current
base, head and affected apps. Its Actions summary shows the reason for each app.

| What the assessor finds | What happens |
| --- | --- |
| No documentation needed: a private helper changed, but usage and setup did not. | Pass with the reason. No fixer runs. |
| Documentation is accurate: the relevant guide already describes the API correctly. | Pass with the path and section or example, even when the guide itself did not change. |
| Documentation is stale or missing: a renamed option is still shown under its old name. | Fail with the mismatch. If repairs are enabled and budget remains, the [docs fixer](../.github/workflows/fix-docs.md) proposes an in-scope Markdown-only repair. Reassess the updated PR after the repair lands. |
| Unverified: the report is missing, a guide cannot be read, or the PR changed during assessment. | Do not pass or dispatch a speculative repair. Inspect the failed step, resolve missing evidence and rerun the gate on the current head. |

Every affected app must be accounted for. If any app is unverified, the gate
does not dispatch repairs for a partial report. Framework-only changes are not
app assessments. No label or comment bypasses verification. See [repair budgets and rechecks](remediation-chaining.md).

If a finding exceeds 500 characters, the gate reports its length and rejects
the whole report rather than truncating a mismatch. Rerun **Gate: Docs drift**
on the current PR head branch for a fresh assessment, not the fixer directly.
