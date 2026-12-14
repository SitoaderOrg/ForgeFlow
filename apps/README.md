# Applications

Keep each project in its own `apps/<app>/` directory with its sources,
manifest, lockfile where applicable, tests and README. The repository root
contains ForgeFlow tooling, not a shared application runtime. There is no app
registry or per-app workflow to maintain.

## Onboard an existing app

In a Copilot client with repository skills, point `/forge-onboard` at the
project directory. For example, if you added `apps/payment-service/`:

```text
/forge-onboard apps/payment-service
```

The skill inspects the project and proposes documentation changes for review.
It also reports which checks recognize the app, what is missing and which
requirements need manual verification. It asks before editing and does not
install dependencies or change CI. Run it again after a toolchain change to
refresh stale guidance without replacing existing guides.

| App-local file | What agents need |
| --- | --- |
| `AGENTS.md` | Runtime, package manager, working directories, setup, build, tests, coverage and how to verify a real outcome. |
| `docs/product.md` | Who uses the app, current behavior, business rules and shareable decision sources. |
| `docs/architecture.md` | Entry points, component boundaries, interfaces with other apps and relevant tests. |
| `docs/context.md` (optional) | Which authorized sources to search and which decisions each owns. See the [context map example](../docs/intent-to-acceptance.md#distributed-product-context). |
| `README.md` | How to get started and where to find the guides. |

Existing guides can stay where they are. Link them from `AGENTS.md` rather
than creating a second source of truth. See the sample [Ferret Heist app](ferret-heist/README.md)
and its [agent instructions](ferret-heist/AGENTS.md).

## Check what CI actually runs

The [build](../.github/workflows/gate-build.yml) and
[test](../.github/workflows/gate-tests.yml) gates look for manifests **inside
each changed app directory**. They do not execute commands from `AGENTS.md`.
For example, `apps/payment-service/Payment.sln` triggers .NET detection, but
a solution only under `apps/payment-service/src/` does not. An unrecognized
test suite blocks non-documentation changes instead of dispatching a test
fixer. Check which commands actually ran on the first PR: detection alone
does not prove the runner executed meaningful tests or enforced coverage.

Then describe the outcome to `/forge`. Name all affected apps when a feature
crosses a boundary, for example:

```text
/forge In apps/customer-portal, show a receipt once apps/payment-service confirms payment.
```

The issue should describe what the customer sees, including what happens if
confirmation never arrives. Separate component tests alone do not demonstrate
that the receipt reaches the customer.