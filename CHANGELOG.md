# Changelog

This project uses [semantic versioning](https://semver.org). Before 1.0, any version may change the protocol.

## Unreleased

- Agents must not reveal a silent alert to anyone who may not be the person in danger
- Relay over the network with sign-in, for agents that run in the cloud (experimental)
- Guides for OpenClaw and cloud agents
- Model tests for deciding when to raise an alert

## 0.1.0 - 2026-12-23

First public draft.

- Protocol specification and JSON schemas
- Local relay with an MCP server and a command line
- Alarm for Windows, macOS and Linux
- Contacts through ntfy, Telegram, Twilio and webhooks
- Optional Noonlight connector, off by default
