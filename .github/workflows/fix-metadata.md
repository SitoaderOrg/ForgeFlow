---
name: 'Fix: PR metadata'
run-name: 'Fix: PR metadata · PR #${{ inputs.pr_number }}'
description: Automatically validates and updates PR title and description using .github/pull_request_template.md when metadata is missing or incomplete
emoji: "✍️"

on:
  workflow_dispatch:
    inputs:
      pr_number:
        description: "Pull request number to remediate (dispatch this workflow on the PR head branch)"
        required: true
        type: string
      findings:
        description: "Gate findings handed over by the pipeline"
        required: false
        type: string
        default: ""
  # Dispatched by the pipeline with GITHUB_TOKEN (actor github-actions[bot]);
  # workflow_dispatch itself already requires write access to the repository.
  roles: all

concurrency:
  group: "gh-aw-${{ github.workflow }}-${{ github.ref }}"
  job-discriminator: ${{ github.ref }}

# Agents edit the branch they are dispatched on and stack their PR onto it; a run left on
# the default branch (the Actions UI default) can never target the feature PR.
if: github.ref_name != github.event.repository.default_branch

engine:
  id: copilot
  # Pinned: "auto" can resolve to models that reject Copilot CLI custom tools (e.g. gpt-5.6-luna-utility).
  # Must be a chat model enabled for the org's Copilot inference (see the api-proxy models.json in run artifacts).
  model: ${{ vars.GH_AW_AGENT_MODEL || 'gpt-4.1' }}
  # Serialize agent jobs repo-wide: parallel remediation agents exhaust the Copilot
  # inference rate limit (HTTP 429).
  concurrency:
    group: "gh-aw-copilot-remediation-agents"
    queue: max
  # One retry (2 attempts): a 429 with a long retry-after should fail fast and hand off to the relay.
  harness:
    max-retries: 1
    initial-delay-ms: 30000
    backoff-multiplier: 2
    max-delay-ms: 180000

permissions:
  contents: read
  pull-requests: read
  issues: read
  copilot-requests: write

tools:
  github:
    mode: "gh-proxy"

strict: true

# Hands off to the remediation relay from the generated conclusion job, whatever the agent's result.
imports:
  - shared/remediation-handoff.md

features:
  copilot-requests: true

safe-outputs:
  update-pull-request:
    title: true
    body: true
    target: "*"
  add-comment:
    max: 1
    target: "*"
---

## Pull Request Context
- **Parent pull request**: #${{ github.event.inputs.pr_number }} — this workflow was dispatched on that PR's head branch, which is checked out in the workspace.
- **Gate findings from the pipeline**:

```text
${{ github.event.inputs.findings }}
```

Always pass `pull_request_number: ${{ github.event.inputs.pr_number }}` (or `item_number` for comments/labels) to safe outputs that target the parent PR.

## Before You Start
Confirm with `gh pr view ${{ github.event.inputs.pr_number }} --json state,headRefName` that the pull request is open and that its head branch is the branch checked out in the workspace (`git branch --show-current`). Your changes and any stacked pull request are based on this branch, and the sandbox cannot fetch other branches. If the pull request is not open or its head branch is different, change nothing: call `noop` explaining that this workflow must be re-dispatched with "Use workflow from" set to the pull request's head branch, and stop.

## Objective
Repair only the title or description flagged by the gate. Preserve other fields. The gate applies the default branch's `FACTORY.md`; do not take policy from the feature branch.

## Context & Inputs
- The PR was flagged with `needs-metadata` for its title, description or missing review guide.
- Use `gh pr view ${{ github.event.inputs.pr_number }} --json title,body,commits,files,headRefName` and `gh pr diff ${{ github.event.inputs.pr_number }}` to review all changes, commit messages, and the branch name.
- Read `.github/pull_request_template.md` to follow the exact expected section format.

## Tasks
1. **Analyze Diff & Intent**:
   - Determine what the changes actually accomplish (bug fix, new feature, docs, chore, etc.).
   - Note key files touched and functions modified.

2. **Formulate PR Title only for a title finding**:
   - Follow Conventional Commits format: `<type>(<scope>): <short description>` or `<type>: <short description>` (e.g., `feat(auth): add JWT login endpoint` or `fix(ci): handle empty pr description`).
   - If the existing title already follows this format correctly and accurately describes the change, keep it. Otherwise, generate an improved title.

3. **Fill PR Template Description only for a description or guide finding**:
   - Use the structure from `.github/pull_request_template.md`.
   - **Summary**: 2-4 concise bullet points explaining what was changed and why.
   - **Type of Change**: Keep only the types that apply to the diff, as plain bullets (no checkboxes), and delete the others.
   - **Linked Issues**: Preserve existing closing references (e.g. `Closes #123`) exactly. Do not infer closing references from branch names or commits. If no issue is linked, leave as `None`.
   - **Review guide**: When flagged, describe the final flow under `## Review guide`, starting with an exact changed repository-relative path. Include impact, risks and a manual verification step. Preserve the author's Size justification and Additional observations. Never invent a justification or approve an exception.
   - **Verification & Testing**: Preserve every AC ID and its evidence (e.g. `AC1: tested movement`), including unverified results. Note changed tests. Never invent evidence.
   - The description must be at least 20 characters and must not contain the words "TODO" or "fill this out" (the gate rejects them).

4. **Apply Safe Outputs**:
   - `update-pull-request`: Update only the flagged `title` or `body` or both.
   - `add-comment`: Post a friendly comment indicating that the PR metadata was automatically drafted based on the diff, and encourage the author to review and customize it.
   - Do **not** touch the `needs-metadata` label: the PR metadata gate removes it once the re-check passes.

## When You Are Done
Stop after your safe outputs: the remediation relay is dispatched automatically when this run ends. It merges any stacked remediation pull request into the feature branch and re-checks the gate. Only the gates decide whether the findings are fixed, so never claim they are.
