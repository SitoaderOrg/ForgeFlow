---
name: challenge-requirements
description: Check a draft issue for blocking ambiguity, missing evidence and conflicting or untestable product requirements.
---

Review as someone who cannot access the original conversation. For investigations
check the questions, constraints and expected findings, not implementation readiness.
For implementation, check the shared and type-specific sections in
`factory/FACTORY.md` against the draft. For each AC ID,
name a concrete observation that would prove it and a counterexample that would
fail it. Check that the set covers the requested outcome, important edge cases,
regressions, constraints and explicit exclusions without adding new scope.

Distinguish product decisions from implementation choices discoverable in code.
Flag conflicting sources, unverifiable adjectives, missing reproduction steps,
dependencies and decisions that require human approval. Never invent thresholds.
Check for omissions relevant to the actual change: permissions, empty states,
failure and retry behavior, accessibility, compatibility, privacy, performance
and how success can be observed. Resolve questions from authoritative context
first. Present only relevant findings in three groups, omitting empty ones:

- Blocking decisions: one precise question per unresolved behavior or risk.
- Recommended improvements: optional changes with a concrete benefit and cost.
- Future opportunities: related work to consider separately, not prerequisites.

Keep suggestions outside the proposed contract. Only incorporate those the
requester accepts, then show the revised draft for approval. Do not turn a
small fix into a questionnaire or publish follow-ups automatically.
Return ready for maintainer review, needs info, needs planning or needs approval,
with reasons. Do not change the issue or authorize implementation.
