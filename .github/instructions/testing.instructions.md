---
applyTo: "apps/**"
---

Test observable outcomes, not internal call sequences. Add focused regression
cases for changed behavior, including meaningful failure paths. Use the
app's existing runner, fixtures and coverage configuration. For changes
spanning apps, exercise the interaction. Do not weaken assertions, skip tests
or lower thresholds. Report unrelated failures separately with reproduction
evidence. Identify checks that still require a human.
