---
name: forge-insights
description: Measure ForgeFlow delivery outcomes and propose evidence-based improvements to intake and verification without changing workflows.
---

Run on demand for the requested period (default: the last 30 days). Use read-only
GitHub issue timelines, linked PRs, Actions runs, PR comments and commit statuses.
Paginate and state the scope and any missing visibility. Do not modify resources.

- For each issue with a ForgeFlow approval from github-actions[bot], associate
  the first implementation PR closing it, excluding stacked repairs. Report the
  number approved, still open and merged, and median time from approval to merge
  for completed items. Count each issue once; exclude missing timestamps.
- Group acceptance reports by implementation PR and commit. Report first-pass
  success, demonstrated mismatches, unverified outcomes and subsequent corrections.
  Separate unavailable evidence and workflow failures from product defects.
- Report intent-to-merge time from the first recorded request separately from
  approval-to-merge. Count manual interventions beyond planned approvals,
  reopened issues, scope failures and repair attempts followed by green gates.
  Show the PR size distribution using the metadata gate's handwritten counts.
  Cite actual billed agent usage per merged feature only if attributable;
  never estimate it from run duration. Flag small samples and missing history.
- For recurring problems, cite concrete issues and gate runs. Propose the
  smallest relevant change to an intake question, skill, test, instruction or
  `factory/FACTORY.md` setting. Separate human and automatic authorizations by policy
  revision where evidence exists. Recommend changes for human review only,
  with a metric to recheck next period. Do not infer causes from timing alone.

Use actual denominators. Say "not available" rather than fabricating data.
