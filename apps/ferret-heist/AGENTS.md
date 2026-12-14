# Ferret Heist

Read `docs/product.md` for game rules and `docs/architecture.md` for boundaries.
Keep the game usable without deployment. Preserve both keyboard and on-screen
controls when changing input behavior. Test state transitions in `tests/` and
check browser-specific behavior in a browser, not just through engine tests.

Use the app's own lockfile and run `npm ci`, `npm run build` and `npm run test:cov`
from this directory. Report any interaction that could not be exercised.
