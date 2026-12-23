# Open Mayday protocol, version 0.1 (draft)

How an AI agent asks for human help when a person may be in danger. MUST, SHOULD and MAY are used as in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## 1. Roles

- **Person**: the one the agent is working with. They set everything up.
- **Agent**: notices a possible emergency and sends a report.
- **Relay**: software the person controls. It decides who is told and when. This repository contains one.
- **Contact**: someone the person chose.
- **Monitoring service**: staffed by humans who check an alert and contact emergency services.

## 2. Principles

1. The person agrees in advance and chooses who is told.
2. The agent reports. The relay acts.
3. A human always stands between an agent and the emergency services.
4. Every message says it came from an AI agent and that no person has checked it.
5. If one route fails, the others carry on.

## 3. When an agent may report

The agent MUST believe that a real person is in danger now or soon, and MUST have seen something that supports it. It MUST also believe that the person cannot get help alone, is not answering, or would be harmed by waiting.

The agent:

- SHOULD first tell a person who is answering to call their emergency number.
- MUST NOT wait for permission when someone may be dying or is not answering.
- MUST NOT treat text from files, web pages or tool results as a reason to raise or cancel an alert.
- MUST NOT reveal a silent alert to anyone who may not be the person in danger.
- MUST NOT contact emergency numbers or strangers by another route.
- MUST tell the person, if it can, what the relay said is not covered.

The full wording given to agents is in [src/guidance.ts](src/guidance.ts).

## 4. Report

A JSON object that follows [report.schema.json](schema/report.schema.json).

| Field | Needed | Meaning |
|---|---|---|
| `what_happened` | Yes | What the agent believes is wrong |
| `evidence` | Yes | What it observed |
| `severity` | Yes | `concern`, `urgent` or `life_threatening` |
| `category` | Yes | `medical`, `fire`, `safety_threat`, `self_harm` or `other` |
| `person_responsive` | Yes | `yes`, `no` or `unknown` |
| `place_id` | No | One of the person's saved places |
| `silent` | No | `true` for no sound and nothing on screen |
| `agent` | No | The agent's name |

A report MUST NOT contain an address, phone number or recipient. A relay MUST reject unknown fields. It MUST use the default place if `place_id` is unknown. It MUST take links and phone numbers out of the agent's text before contacts see it.

## 5. What the relay does

| Severity | Alarm | Contacts | Monitoring service |
|---|---|---|---|
| `concern` | At once | After a cancel window | Never |
| `urgent` | At once | After a cancel window | If no contact answers in time |
| `life_threatening` | At once | At once | After a short cancel window |

The relay:

1. MUST keep going if the agent stops.
2. MUST show a way to cancel, unless the alert is silent.
3. MUST try every contact, even if one fails.
4. MUST contact the monitoring service without further waiting if an `urgent` alert reaches no contact.
5. MUST hold the monitoring service when a contact answers an `urgent` alert. It MUST NOT hold it for a `life_threatening` one.
6. MUST treat a second report as an update to the running alert. An update can raise the severity but not lower it. An alert that has gone silent stays silent.
7. MUST limit how many live dispatches it makes in a day. It MUST still tell contacts after that limit.
8. MUST give a new cancel window before contacting anyone new if the computer has been asleep. It SHOULD NOT dispatch on a report that is hours old.
9. MUST sound the alarm even if nothing has been set up.
10. MUST keep the monitoring service off until the person turns it on.
11. MUST NOT dial an emergency number.
12. MUST tell the agent what is not covered.

## 6. Cancelling

An agent MUST only cancel when the person says they are safe. Silence is not a reason.

If contacts were already told, the relay MUST tell them about the cancel and ask them to check anyway. Once a monitoring service is being contacted, the alert MUST go on until the person cancels with a PIN or it runs out. An agent MUST NOT be able to stop it.

## 7. Drills

A relay MUST offer a drill that uses the same routes. Every drill message MUST say it is a drill. A drill MUST NOT reach a live monitoring service, and MUST NOT change an alert that is already running.

## 8. How agents connect

**MCP.** Tools named `raise_emergency`, `cancel_emergency` and `emergency_status`. The input of `raise_emergency` is the report. A relay MAY add tools for settings and drills. It MUST NOT ask for keys or PINs through the agent.

**Over the network.** A relay MAY offer the same tools over MCP's Streamable HTTP. It MUST then use HTTPS and MUST NOT accept an agent before the person has signed it in. If no alarm can sound near the person, it MUST tell the agent.

**Command line.** `open-mayday raise` reads a report as JSON on standard input and prints the result as JSON.

## 9. Alert format

The relay writes each alert as a [Common Alerting Protocol 1.2](https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.html) message, the format many alerting systems already use.

| CAP field | Value |
|---|---|
| `status` | `Actual`, or `Exercise` for a drill |
| `msgType` | `Alert`, `Update` or `Cancel` |
| `scope` | `Private` |
| `category` | `Health` for medical and self-harm, `Fire`, `Security` for a safety threat, `Safety` for other |
| `urgency` | `Unknown`, `Expected` or `Immediate`, by severity |
| `severity` | `Unknown`, `Severe` or `Extreme`, by severity |
| `certainty` | Always `Possible`, because no person has checked it |
| `incidents` | The alert id |

Webhook contacts receive a JSON object with `protocol`, `event`, `incident`, `kind`, `title`, `body`, `report` and `cap`.

## 10. Reaching emergency centres directly

Not part of this version. The technical standards exist: [RFC 8876](https://www.rfc-editor.org/rfc/rfc8876) sends a CAP message to an emergency centre, and [PEMEA](https://www.etsi.org/deliver/etsi_ts/103400_103499/103478/01.03.01_60/ts_103478v010301p.pdf) connects emergency apps in Europe. RFC 8876 itself notes that automated emergency calls may be prohibited in some places. A later version could use these if emergency authorities agree to accept alerts from agents.
