# Open Mayday

A free, open protocol that lets an AI agent get human help when the person it is working with may be in danger.

Agents have already improvised here. One reportedly [turned a laptop up to full volume to wake its user's roommates](https://news.ycombinator.com/item?id=50994260). Open Mayday gives them a proper way to do it, set up in advance by the person it protects.

> **This is not an emergency service.** It can fail, and it does not call 911, 112 or any other emergency number. If you can call for help yourself, do that. Read [SAFETY.md](SAFETY.md) before you rely on it.

## What happens in an emergency

1. The agent calls one tool, `raise_emergency`, and says what it saw and how serious it is.
2. An alarm sounds on the computer, and a page opens with a button to cancel.
3. Your own contacts get a message with your saved address. They can press "I'm on it".
4. If you connected a monitoring service, its staff check the alert and contact emergency services.

| Severity | Alarm | Contacts | Monitoring service, if connected |
|---|---|---|---|
| `concern` | At once | After 120 s | Never |
| `urgent` | At once | After 60 s | 5 min later, unless a contact answers |
| `life_threatening` | At once | At once | After 15 s |

You can change these times. Cancelling stops everything that has not gone out yet.

The agent never supplies an address or a phone number. Those come only from your settings, so a tricked agent cannot send responders to a stranger.

## Set it up

You need [Node.js](https://nodejs.org) 22 or later.

```sh
git clone https://github.com/Heatman1901/open-mayday.git
cd open-mayday
npm ci
node dist/src/cli.js setup
```

The settings page opens in your browser. Add your address and at least one contact, save, then press **Run a drill**. The drill is loud for about 8 seconds.

Open Mayday is not on npm yet. A package with this name there would not be ours.

Then connect your agent. For Claude Code:

```sh
claude mcp add --scope user open-mayday -- node /full/path/to/open-mayday/dist/src/cli.js mcp
```

For other MCP clients:

```json
{ "mcpServers": { "open-mayday": { "command": "node", "args": ["/full/path/to/open-mayday/dist/src/cli.js", "mcp"] } } }
```

**Allow the alert tool in advance.** Many agents ask you to approve each tool call, and you can't approve anything if you are unconscious. In Claude Code, add this to `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__open-mayday__raise_emergency", "mcp__open-mayday__emergency_status"] } }
```

You can also ask your agent to "open the Open Mayday settings". Keys and PINs go into the page, never into the chat.

### Proactive and cloud agents

- **OpenClaw** can start Open Mayday itself. See [the OpenClaw guide](docs/openclaw.md).
- **Agents that run in the cloud**, such as Claude Duet and Muse, need a relay they can reach over the internet. You can [host one yourself](docs/cloud-agents.md). This is experimental.

We have not tested any of these agents yet.

### Agents without MCP

Agents without MCP can use the command line. `node dist/src/cli.js guidance` prints the rules, and `node dist/src/cli.js raise < report.json` raises a real alert. [examples/report.json](examples/report.json) shows the format.

## Ways to reach contacts

| Channel | Cost | Can answer "I'm on it" |
|---|---|---|
| [ntfy](https://ntfy.sh) app | Free, no account | Yes |
| Telegram bot | Free | Yes |
| Phone call and SMS through your Twilio account | You pay Twilio | No |
| Webhook | Depends on you | No |

A phone call is the most likely to wake someone at night.

## Connecting a monitoring service

This is optional and off by default. Open Mayday has a connector for [Noonlight](https://docs.noonlight.com/docs), whose staff check alerts and contact emergency services.

- You need your own Noonlight account. You agree to their terms and pay them directly.
- Their developer docs say the API covers the 50 US states only.
- Start in sandbox mode with a token from their developer portal.
- Before going live, tell Noonlight that an AI agent will raise the alerts, and get their agreement in writing. We have not asked them.
- The connector follows their public docs. It has been tested against a fake server, not against Noonlight.

## Status

Version 0.1, a first draft. The protocol is in [SPEC.md](SPEC.md). The alarm has been run on one Windows computer. On macOS and Linux it has only been run by automated tests with the sound off. No emergency authority has reviewed or approved this project.

We do not know how well AI models recognise real emergencies. Claude Sonnet 5.6 did well on our [invented conversations](evals/README.md), but they are short and it is the only model tested so far.

The code was written with an AI coding agent, directed by a person.

## Help wanted

We need testing on real macOS and Linux computers, monitoring services outside the US, other languages, and advice from people who work in emergency call centres. See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as described in [SECURITY.md](SECURITY.md).

## Licence

[Apache 2.0](LICENSE). Free to use, change and share. It comes with no warranty.
