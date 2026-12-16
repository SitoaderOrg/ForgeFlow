# ForgeFlow

Getting AI to write code is one part of delivering software. The harder question
is whether the change solves the problem someone raised in the first place.
That intent can get lost each time work passes from one person or tool to another.

ForgeFlow is a **software factory on GitHub**. You define what should change
and what would count as success. GitHub Actions coordinates specialized agents
to triage the request, build the change, repair problems and check the result
against the original issue. You set the rules for when work can proceed on its
own and when it needs a person.

It's a working example of the [Bright Factory Framework (BFF)](https://aka.ms/bff)
at **medium autonomy**. It covers planning, building and verifying a change,
rather than monitoring it after release.

## What to expect

- **Start with a need, not a technical plan.** Describe who needs something
  to change and why. ForgeFlow helps turn that into a request you can review,
  with a clear way to tell whether it worked.
- **Know when it's your turn.** Routine work can move ahead under rules your
  team sets. If a request is unclear, a change is sensitive or an automatic
  fix hasn't worked, the factory tells you what needs attention and why.
- **Judge the result, not just the activity.** At review time, you can see
  what was requested, what the checks showed and what couldn't be verified.
  A person uses that evidence to decide whether to accept the change.

## You stay in control

- **One dial.** `factory.autonomy` in `factory/FACTORY.md` sets how much can
  start without a person: `assisted` (always ask), `selective` (small,
  low-risk work) or `autonomous` (also medium work).
- **Risky work always needs a person.** Authentication, payments, security,
  customer data and other sensitive areas are never started automatically.
- **Fixes have limits.** Agents only repair agreed kinds of failures, a few
  times at most. After that the PR is handed to a person.
- **Same checks for everyone.** Pull requests from people and agents go
  through the same engineering checks, code review and security scan.
- **Agents never merge.** A person makes the final decision on every change.

## Try it

1. Follow the [factory setup guide](factory-setup.md) to configure the repository.
2. In Copilot (CLI or app), run `/forge-onboard` to check the repository is
   ready. It doesn't change anything.
3. Run `/forge` and describe a small change to the sample game in
   [`apps/ferret-heist`](apps/ferret-heist/README.md).
4. Follow the **Next** line in the issue comment, and watch the pull request
   arrive.

To add your own project, put it in its own folder under `apps/` and run
`/forge-onboard apps/<app>` ([guide](apps/README.md)).

## Learn more

- [How ForgeFlow works in detail](docs/how-it-works.md): labels, gates and
  workflows
- [Factory policy and settings](factory/FACTORY.md)
- [From issue to accepted change](docs/intent-to-acceptance.md)
- [How agents fix failing checks](docs/remediation-chaining.md)
- [Copilot code review](docs/review.md) · [Security](docs/security.md)
- [Test scenarios](docs/factory-scenarios.md)
- Use `/forge-insights` to measure lead time, first-pass acceptance and repairs.
