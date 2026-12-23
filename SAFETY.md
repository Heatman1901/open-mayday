# Safety and limits

Read this before you rely on Open Mayday.

## Who is responsible for what

- This project is software and a specification. Nobody here runs a server, watches alerts or sends help.
- You run it on your own computer. You choose the contacts and services, and you keep it working.
- If you connect a paid service, the contract is between you and that service. You are responsible for false alarms, permits and any fees or fines.
- Laws on automated emergency alerts differ by country and state. Check yours before you connect a service.
- The licence excludes warranty and liability as far as the law allows. It is not legal advice.

## When it will not help

- **The agent is not running.** An agent only notices something while it is working. It cannot see that you went quiet after it finished its turn.
- **The agent gets it wrong.** It can miss a real emergency or raise a false one.
- **The agent waits for your approval.** Allow the alert tool in advance, as the README explains.
- **The computer is off, asleep or offline.** Open Mayday asks the computer to stay awake during an alert, but closing the lid can still stop it. After a sleep of more than an hour it no longer contacts the monitoring service.
- **Your headphones are connected.** The alarm plays through whatever output is in use.
- **You are somewhere else.** The saved address may not be where you are. Messages say so.
- **Some apps stop everything they started when they close.** An alert normally keeps going in its own process, but such an app can end it.

Run a drill after setup and every few months.

## When a loud alarm is the wrong thing

If another person is the danger, noise can make it worse. Agents are told to set `silent` in that case. There is then no sound and no page, and contacts are warned not to phone. Do not choose a contact you may need protection from.

Agents are also told not to reveal a silent alert if someone else may be typing. This can fail, and earlier messages stay on the screen. Close or hide the chat if you can do it safely.

## Security

- **Tricked agents.** Text in a web page or file could push an agent into raising an alert. The agent cannot supply an address, phone number or contact. It gets one alert at a time, and at most two live dispatches in 24 hours. Links and phone numbers are taken out of its text, and every message says no person has checked it.
- **False cancels.** A tricked agent can cancel an alert. If contacts were already told, they hear about the cancel and are asked to check anyway. If not, they hear nothing. Once a monitoring service has been contacted, cancelling needs your PIN.
- **Scams.** A message can still contain false claims, because an agent wrote part of it. Tell your contacts to check on you directly, and never to send money because of an alert.
- **What this does not stop.** A program that can run commands as you can read and change the settings file. The PIN protects against mistakes, not against malware.
- **A relay on the internet.** If you [host one](docs/cloud-agents.md), anyone can reach its sign-in page. Only your code lets an agent in. Someone could try to trick you into typing it, so only do that when you are connecting an agent yourself.
- **Saved data.** Your settings, keys and past alerts are stored unencrypted in `.open-mayday` in your home folder. Delete old alerts from its `incidents` folder when you like.
- **ntfy topics.** Anyone who knows the topic name can read the alerts, so keep it private or run your own ntfy server.

To report a security problem, see [SECURITY.md](SECURITY.md).
