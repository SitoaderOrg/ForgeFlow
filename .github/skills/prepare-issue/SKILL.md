---
name: prepare-issue
description: Draft an observable, bounded implementation contract from confirmed requirements or refine a GitHub issue.
---

Read the target default branch's `factory/FACTORY.md` and matching `.github/ISSUE_TEMPLATE/`
form: `feature.yml` (`feat`), `bug.yml` (`bug`), `documentation.yml` (`docs`),
`engineering.yml` for `refactor`, `perf`, `test`, `build`, `ci` or `chore`
(select it under Kind) or `investigation.yml` for research.
Return the proposed title, form label and body. Do not publish or apply labels.
Preserve useful details and flag conflicting classifications when refining.

Use each form field's `attributes.label` as a `##` heading, not its ID or
description. For implementation, check `contracts.issues.required` plus
`contracts.issues.types` for the proposed label. Optional at submission does
not mean optional for assignment. Flag missing decisions outside the body;
never fill gaps with guesses or placeholders. For investigations, capture
questions, constraints and expected findings instead of implementation criteria.

Write Scope as the affected `apps/<app>/` paths or framework area, authorized
changes, constraints and exclusions. For bugs include the relevant environment.
Use one unique checkbox per line under Acceptance criteria, starting at AC1:
`- [ ] AC1: Given a starting state, an action produces an observable result.`
Replace the example with a confirmed outcome. One is enough for a small change.
Keep verification notes outside that section. Do not prescribe implementation
unless necessary. Explicitly separate implementation
prerequisites from related links and non-code readiness decisions.
For work spanning apps, name the affected interfaces and include an observable
criterion for the integrated outcome, not just separate component checks.
Reference a separate design only when cross-cutting decisions justify one.
