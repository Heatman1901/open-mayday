# Contributing

Thank you for helping. This software may be used on someone's worst day, so we prefer simple and reliable over clever.

## Where help is needed

- Running the [model tests](evals/README.md) on different models, and writing harder example conversations
- Trying Open Mayday with [OpenClaw](docs/openclaw.md) and [cloud agents](docs/cloud-agents.md)
- Testing the alarm on real macOS and Linux computers
- Monitoring services outside the US
- Alarm and message text in other languages
- Checking the emergency numbers in `src/numbers.ts`
- Advice from people who work in emergency call centres, crisis support or this area of law

## Making a change

1. For a change to the protocol, open an issue first.
2. You need Node.js 22 or later. Run `npm ci`, then `npm test`.
3. Run `npm run schema` if you changed `src/types.ts`.
4. Open a pull request.

## Rules

- A report must never carry an address, phone number or recipient.
- Nothing may dial an emergency number.
- If one route fails, the others must carry on. Add a test for it.
- Tests must not make a sound or contact a real service.
- Never put real personal data or keys in code, tests or issues.
- Think hard before adding a dependency. There are four today.
- You may use AI tools. You must understand and have tested what you send.

To add a contact channel, start with `src/channels/contacts.ts`. Each channel has a `send` function and, if it can tell, an `acknowledged` function.

By contributing you agree that your work is under the [Apache 2.0 licence](LICENSE). Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).
