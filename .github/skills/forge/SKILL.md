---
name: forge
description: Turn a request, meeting, product document or existing GitHub issue into approved, implementation-ready ForgeFlow issues. Use for /forge or requests to prepare work for Copilot.
---

# Prepare work for ForgeFlow

Accept natural language, links or an issue number. Read `factory/FACTORY.md` from the
target default branch. Do not implement the change, assign an agent or add
the authorization label. Tell the requester if publishing can start Copilot.

1. Use the sibling `gather-context` skill. Identify the affected apps or framework
   area, intended user, current behavior, desired change and related work.
   If app guidance is missing, suggest `/forge-onboard apps/<app>` without
   requiring onboarding or writing app documentation during intake.
2. Draft with `prepare-issue` using the matching issue form and `contracts` in
   `factory/FACTORY.md`. For investigations, clarify the question and expected evidence
   instead of planning code changes. For implementation, estimate review effort from likely files and
   responsibilities. Use `decompose-work` for multiple outcomes or work likely
   to exceed `reviewability.justification-above`. Keep a small fix to one short issue.
3. Run `challenge-requirements` on each draft. Ask the requester only for
   unresolved product decisions that change behavior or scope. If blocked,
   present the draft with open questions; never convert guesses to requirements.
4. Show the exact titles, bodies, classification labels, destination repository, sub-issues and
   blocking relationships. Include the mapped approval blocker at creation
   for parents and dependent issues so delegation cannot outrun linking.
   If this is not possible, return drafts instead. Keep optional suggestions separate.
   Obtain explicit approval before publishing or editing. For an existing issue
   preserve the author's context and re-read it before writing; stop on new edits.
5. Use native GitHub issue tools to create or update approved issues. Include
   the agreed form label at creation. Never replace a conflicting label without
   a decision or publish an investigation as implementation. Link child
   issues to their parent using GitHub sub-issues. Create approved native
   "blocked by" relationships after resolving issue numbers (for example,
   `gh issue edit <dependent> --add-blocked-by <prerequisite>`). Verify the
   relationships, checking for cycles and already present links before adding.
   A textual reference is not a dependency. If linking fails, explicitly flag
   the affected issue as not ready and explain the manual step. Report the
   actual links, unresolved dependencies and partial failures. Never duplicate
   issues on retry. If access is unavailable, return copyable drafts instead.

Do not require a spec, plan, or external connector for work already described
well enough to verify. Do not copy private meeting notes into a public issue.
