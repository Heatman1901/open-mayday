# Open Mayday with OpenClaw

[OpenClaw](https://docs.openclaw.ai) can start Open Mayday as a local MCP server. This guide follows OpenClaw's documentation. We have not tested it with a running OpenClaw yet, so please [tell us](https://github.com/Heatman1901/open-mayday/issues) how it goes.

## Where to install it

Install Open Mayday on the computer that runs OpenClaw, as the [README](../README.md#set-it-up) describes. The alarm sounds on that computer.

If OpenClaw runs on a rented server, your contacts still get messages, but nobody hears the alarm. To hear it at home, run Open Mayday at home and connect to it as a [cloud agent](cloud-agents.md) does.

## Connect it

```sh
openclaw mcp add open-mayday --command node --arg /full/path/to/open-mayday/dist/src/cli.js --arg mcp
openclaw mcp doctor open-mayday --probe
```

The second command should list `raise_emergency`. If your agent uses the `minimal` tool profile, it can't see MCP tools. Use `coding` or `messaging`.

## Let it raise an alert without asking

You can't approve anything if you are unconscious. OpenClaw's default setting for Codex models doesn't ask. If yours does ask, run a drill and choose **Allow Always**. That covers one tool at a time, so do the same when your agent first uses `emergency_status`. For `raise_emergency` itself, there may be no safe moment to do this. You can allow the whole server instead:

```sh
openclaw mcp configure open-mayday --approval approve
```

This also lets the agent cancel alerts and run drills without asking.

## Scheduled checks

OpenClaw has a **Proactive check** job. It is off at first and runs every 30 minutes once you turn it on. With it, the agent can come back to you if you wrote something worrying and then went quiet.

```sh
openclaw automations list --all
openclaw automations edit <job-id> --message "Look at our recent messages. If I described danger or asked you to check on me and have not answered since, ask me if I am OK. If I still do not answer at the next check, follow the Open Mayday rules. Silence alone is not an emergency. Otherwise reply NO_REPLY."
openclaw automations scratch <job-id> --set "Nothing to follow up."
openclaw automations enable <job-id>
```

The job is skipped while its notes are empty, which is why the third command writes one.

You can also ask directly: "Check on me in 30 minutes, and if I don't answer, get help."

**A check every 30 minutes is slow.** It is no replacement for a fall detector, a medical alarm or a person who looks in on you.

## Try it

Ask your agent to "run an Open Mayday drill". It is loud for about 8 seconds and messages your contacts, marked as a drill.
