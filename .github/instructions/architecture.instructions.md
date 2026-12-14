---
applyTo: "apps/**"
---

Check each app's architecture guide and existing imports before adding a
dependency. Respect module ownership and public interfaces. Do not import
another app's private implementation or move app dependencies to the root.
Preserve existing contracts and data compatibility unless explicitly changed
by the issue. Stop for a decision if delivery requires a new app boundary,
migration or breaking change outside the approved scope.
