---
name: decompose-work
description: Split a large ForgeFlow request into independently verifiable child issues with explicit dependencies.
---

Estimate the changed files, apps, risks and review effort, not just lines.
Use `reviewability` from `factory/FACTORY.md`. Aim for `preferred-lines` handwritten
lines added plus deleted; above `justification-above` propose a split or
explain why one atomic change is necessary. Above `approval-above`, plan
smaller increments by default. Keep tests and docs with their behavior.
Keep one issue unless separate increments can be implemented and reviewed
independently. Split by usable behavior rather than frontend/backend/test layers.
Retain cross-cutting decisions on the parent. For each child use `prepare-issue`
with local AC IDs, explicit dependencies and any shared constraints needed
without reading private sources. Map every original criterion to a child or
an integration check; report gaps, conflicting ownership and dependency cycles.

Return a dependency-ordered proposal, noting which children can run in parallel.
Use sub-issues for grouping and native GitHub "blocked by" relationships only
for hard prerequisites. A parent is not a prerequisite. For non-code or
external prerequisites, identify who must confirm readiness before approval.
The parent tracks progress and is not an implementation assignment. Do not
publish children or mark them ready until the maintainer reviews the proposal.
