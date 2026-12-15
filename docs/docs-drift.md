# Step 6: Semantic Documentation Evaluator & Autonomous Updater

Documentation drift is fundamentally semantic: a shell script cannot discern whether newly introduced code represents public interface changes, complex business logic, or trivial private refactoring. 

Rather than relying on brittle line counts or regex filename heuristics, this step delegates documentation evaluation to a specialized **GitHub Agentic Workflow (`.github/workflows/fix-docs.md`)** that semantically comprehends code changes and authors missing documentation in a stacked pull request.

---

## Architecture Overview

```mermaid
flowchart TD
    PR[PR Created / Synchronized] --> Gate{Source without Markdown in the same app?}
    Gate -->|No| DoneNoAction
    Gate -->|Yes, no current exemption| DocAgent[Autonomous Doc Evaluator & Updater\n.github/workflows/fix-docs.md]
    Gate -->|Current exemption| DoneNoAction
    
    DocAgent --> SemanticEval{Semantically Evaluate Diff\nagainst Documentation Criteria}

    SemanticEval -->|Skip: Refactor / Typos / Internal| DoneNoAction[No Docs Needed / Clear 'docs-failed']
    SemanticEval -->|Docs Already Present| ClearLabel[Clear 'docs-failed' / Exit Cleanly]
    SemanticEval -->|Docs Missing for Public API/Schema/Logic| ApplyLabel[Apply 'docs-failed' Label]

    ApplyLabel --> AuthorDocs[Draft Idiomatic Markdown & API Usage]
    AuthorDocs --> StackedPR[Open Stacked PR on Feature Branch\nTagged: docs-remediation]

    StackedPR --> AutoMerge[Auto-Merged into Feature Branch\n.github/workflows/relay.yml\nSquashes commit & posts audit link\nGate clears docs-failed on recheck]
    AutoMerge --> Recheck([Feature Branch Updated & Docs gate re-checked alone])
    Recheck --> DoneNoAction
```

---

## 1. Documentation Decision Criteria

The agent evaluates changes flagged by the per-app pre-check:

### ✅ Document These:
- **Public APIs & Interfaces**: Exported functions, classes, interfaces, or HTTP/REST endpoints.
- **Complex Logic & Calculations**: Complex algorithms, non-obvious business rules, or mathematical formulas.
- **Architectural & Workflow Changes**: New CI/CD steps, state machines, or orchestrations.
- **Breaking Changes**: Changed function signatures, renamed parameters, or modified contracts.
- **New Dependencies & Integrations**: Added third-party packages, SDKs, or cloud services.
- **Security & Auth Models**: Permission changes, cryptographic rules, or authentication changes.
- **Database Schemas & Data Models**: Database migrations, entity models, or schema updates.

### ❌ Skip These (No Documentation Required):
- Minor refactorings, style updates, or lint fixes.
- Private internal helpers with straightforward implementation.
- Trivial typo fixes, comments, or variable renaming.
- Pure code moves or imports reorganization without behavior changes.
- Patch-level dependency bumps.

---

## 2. Autonomous Documentation Updater (`.github/workflows/fix-docs.md`)

- **Documentation Drift Gate (`.github/workflows/gate-docs.yml`)**:
  - Checks the complete PR file list per app. Source removals and both sides of moves count. Only non-deleted Markdown in the same app counts as a documentation update. Changing app B's README cannot satisfy app A. This checks presence, not relevance.
  - Otherwise fails with `docs-failed` and dispatches the documentation agent with the list of undocumented source files.
  - An exemption needs `docs-not-required` and an Actions bot comment starting with `Docs not required for <full head SHA>:`. A new push needs a fresh decision. An incomplete file list or missing decision output fails the gate.
- **Autonomous Execution**:
  - Dispatched by the drift gate (`workflow_dispatch` with `pr_number`/`findings`).
  - Comprehends whether docs are required; if not, applies `docs-not-required` so the gate passes on the next run.
  - If required, writes documentation matching project conventions (`README.md`, `docs/`) and proposes changes in a stacked PR.
  - For an exemption, records `docs-not-required` with an exact-commit explanation. The gate owns result labels. An exemption or no source changes shows neither `docs-passed` nor `docs-failed`.
- **🔒 Strict Guardrail: Documentation Files Only**:
  - The agent is **strictly prohibited from touching application code, business logic, tests, or build configuration**.
  - It only authors or modifies Markdown documentation files.
- **Stacked Pull Request**:
  - Generates all documentation changes in a single stacked pull request targeting the author's feature branch.
  - Leaves a parent PR comment directing the author to review and merge the doc updates.
1. **Analyze Diff & Public APIs**: Identifies newly added functions, exported types, configuration options, or CLI flags.
2. **Discover Existing Structure**: Discovers project documentation style in `README.md` or `docs/`.
3. **Draft Idiomatic Markdown**:
   - Usage examples and runnable snippets.
   - Parameter tables and return type contracts.
   - Behavior and architecture descriptions.
4. **🔒 Strict Guardrail: Documentation Files Only**:
   - The agent is **strictly prohibited from touching application code, business logic, tests, or build configuration**.
   - It only authors or modifies Markdown documentation files.
5. **Stacked Pull Request**:
   - Generates all documentation changes in a single stacked pull request targeting the author's feature branch.
   - Leaves a comment on the parent PR directing the author to review and merge the doc updates.
