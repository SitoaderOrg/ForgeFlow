## Summary
<!-- Briefly explain what changes this PR introduces and why. -->

## Type of Change
<!-- Keep the types that apply and delete the others (plain bullets, so they are not counted as tasks). -->
- 🐛 Bug fix (non-breaking change which fixes an issue)
- ✨ New feature (non-breaking change which adds functionality)
- 💥 Breaking change (fix or feature that causes existing functionality to not work as expected)
- 📝 Documentation update
- 🧪 Tests / Refactoring / Maintenance

## Linked Issues
<!-- For approved work, link one implementation issue using Closes #123. -->

## Review guide
<!-- For app PRs when require-review-guide is on, start with a changed repository-relative path. Explain the flow, risks and a manual check. Optional for one non-renamed app README or docs page within FACTORY.md's preferred-lines limit. -->

## Size justification
<!-- Above FACTORY.md's justification-above limit (handwritten lines added + deleted), explain why this cannot be split. Otherwise omit. -->

## Additional observations
<!-- Optional: unrelated findings left unchanged, not part of the approved scope. -->

## Verification & Testing
<!-- Map each AC ID to a test or observation (AC1: verified movement) and state what remains unverified. Include reproduction instructions. -->
- [ ] Unit tests pass locally
- [ ] Linters and formatters pass locally

---

### 📋 PR Quality Guidelines & Gate Expectations
To help your PR pass automated CI gates smoothly, please ensure:
1. **Branch Naming**: Use `conventions.branches.allowed-prefixes` in the default branch's `FACTORY.md` (e.g., `feat/add-search`). Keep GitHub-generated agent branches.
2. **Commits and PR Title**: Check `conventions.commits.conventional` and `conventions.pull-requests.conventional-title` for [Conventional Commits](https://www.conventionalcommits.org/):
   - Format: `<type>(<scope>): <subject>` or `<type>: <subject>`
   - Examples: `feat(auth): add JWT login endpoint`, `fix: handle null response in user profile`
3. **Description**: Replace placeholders and provide at least a brief summary of your changes.
