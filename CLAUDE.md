# CLAUDE.md - Open Mayday

Open protocol and local relay that lets an AI agent get human help for a person in danger. Public repo, Apache 2.0.

- `SPEC.md` is the protocol. `src/guidance.ts` is what agents are told. Keep them, `README.md` and the code in step.
- `src/engine.ts` runs one alert, in its own process started by `src/relay.ts`. `src/types.ts` holds every data shape.
- `src/channels/` has the contact channels and the Noonlight connector. `src/alarm.ts` has the sound scripts.
- `src/remote.ts` is the relay over the network, with sign-in for one owner. Guides are in `docs/`.
- `npm test` builds and runs everything against fake local servers. Run `npm run schema` after changing `src/types.ts`.
- `evals/` tests how well a model decides when to raise an alert. It uses a stand-in and costs the user's credits, so ask before running it.

## Rules

- Never sound a real alarm in tests. Use `alarm: { enabled: false }` or volume 0.
- Never contact a real service in tests. Set `OPEN_MAYDAY_HOME` to a temp folder.
- A report must never carry an address, phone number or recipient.
- No code path may dial an emergency number.
- Start programs by full path. The working folder can be an untrusted project.
- An error on one route must not stop the others.
- Never log keys, tokens or PINs. HTTP errors must not include the URL.
- Keep `GUIDANCE` within 2,000 characters. OpenClaw cuts off the rest.
- Write docs in plain English with no em dashes. Do not claim something was tested if it was not.
