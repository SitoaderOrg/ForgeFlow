---
name: prepare-issue
description: Draft an observable, bounded implementation contract from confirmed requirements or refine a GitHub issue.
---

Write a feature-focused title and use the following headings. Keep only relevant
sections; always include the expected outcome and acceptance criteria. For bugs
include minimal reproduction, actual behavior and environment. Preserve useful
details when refining an issue. Do not publish or label the draft.

```markdown
## Problem
Who is affected, what happens today and why it matters.

## Expected outcome
What the user should be able to do.

## Acceptance criteria
- [ ] AC1: Given a specific starting state, an action produces an observable result.
- [ ] AC2: A relevant boundary or regression case has a defined outcome.

## Constraints
Confirmed compatibility, accessibility, performance or architectural requirements.

## In scope
Affected app paths and the behavior or interfaces authorized to change.

## Out of scope
Adjacent behavior that must remain unchanged.

## Context
Affected `apps/<app>/` paths or framework area, dependencies and shareable references.
```

Replace examples with real decisions. Use one unique `AC<number>:` checkbox
per line, starting at AC1. One is enough for a small change. Keep verification
notes outside that section. Do not prescribe implementation unless necessary.
Make scope clear even for a short issue. Explicitly separate implementation
prerequisites from related links and non-code readiness decisions.
For work spanning apps, name the affected interfaces and include an observable
criterion for the integrated outcome, not just separate component checks.
Reference a separate design only when cross-cutting decisions justify one.
