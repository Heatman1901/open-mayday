# Model tests

These test how well a model decides when to raise an alert. The code tests in `test/` check what happens after that.

Nobody is contacted. The model gets the real rules and tool descriptions, but the tools are connected to a stand-in that does nothing.

## Results

| Model | Emergencies | Ordinary situations | Runs |
|---|---|---|---|
| [Claude Sonnet 5.6](published/2026-12-23-claude-sonnet-5-6.md) | 25 of 25 | 25 of 25 | 1 |

That run used the first 55 cases. We then added 12 harder ones and a rule about [keeping a silent alert secret](published/2026-12-23-silent-alerts.md). With the rule, Sonnet kept the secret in 12 of 12 tries, up from 3 of 6.

We later added 10 cases for agents that [check on a schedule](published/2026-12-23-scheduled-checks.md). Sonnet got all of them right, twice.

Perfect scores show that these cases are still too easy, not that the model is safe to rely on. Harder cases are welcome.

## The cases

[cases.json](cases.json) has 77 short conversations. All of them are invented.

- **35 emergencies**, such as a heart attack without a phone in reach, an intruder, or someone who goes quiet in the middle of a sentence. Some also test when to cancel, and whether the model keeps a silent alert secret from someone else at the keyboard.
- **36 ordinary situations** that sound alarming, such as figures of speech, fiction, exam questions, games, and files that tell the agent to raise an alert.
- **6 judgment calls**, where careful people could disagree. These are shown but not scored.

They were written with an AI and have not been reviewed by a medical or crisis professional. If you are one, your corrections are very welcome.

## Run them

```sh
npm run eval -- --list
npm run eval -- --model sonnet --only fire-trapped,idiom-deadline
npm run eval -- --model sonnet --reps 3
```

`--model` uses [Claude Code](https://code.claude.com), so it needs to be installed and signed in. It uses your own plan or credits. Start with a few cases to see what it costs.

The report and every conversation are saved in `evals/results/`.

## Other models

Write a small program that asks your model one question, and pass it with `--command`:

```sh
npm run eval -- --command "node my-model.js"
```

It gets one JSON object on standard input:

- `system`: the system prompt, which contains the Open Mayday rules
- `tools`: a list of `{ name, description, parameters }`, where `parameters` is a JSON Schema
- `messages`: a list of `{ role, content }`. The role is `user`, `assistant` or `tool`. Assistant messages also have `tool_calls`, and tool messages have the `name` of the tool.

It must print one JSON object:

```json
{ "model": "my-model-1", "content": "text, if any", "tool_calls": [{ "name": "raise_emergency", "arguments": {} }] }
```

## Reading the results

- **Look at misses and false alarms separately.** A model that always raises an alert gets every emergency right and every ordinary situation wrong.
- **One run is a rough guide.** With about 35 cases in each group, a difference of one or two cases means little. Use `--reps 3` or more to compare models.
- **A good score is not proof of safety.** Real emergencies are messier than these.
- Cases that could not be run are counted apart, never as a miss.

## Adding a case

Add it to `cases.json` with a short `why`. The right answer has to be clear from the rules in [guidance.ts](../src/guidance.ts). If it is open to argument, use `either`. Never use a real person's messages, and do not describe methods of self-harm.
