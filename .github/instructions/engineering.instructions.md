---
applyTo: "apps/**"
---

Implement one approved outcome at a time. Choose the simplest solution that
fits the app's existing patterns. Reuse existing helpers; avoid duplicate
logic, speculative abstractions, dead code and unrelated formatting.
Keep control flow shallow. Explain why a new dependency is necessary and
why existing tools are insufficient.

For review, compare the entire final diff with the approved issue. Flag
unnecessary changes, excessive complexity or duplication introduced by the
diff. Cite the affected path, impact and a smaller alternative. Distinguish
regressions from pre-existing debt and preferences. A review suggestion does
not authorize new work.
