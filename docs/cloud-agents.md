# Agents that run in the cloud

Some agents, such as Claude Duet and Meta's Muse, run on their maker's servers. They can't start a program on your computer, so they need a relay they can reach over the internet. You run that relay yourself.

**This is new and experimental.** The sign-in and the alert path have automated tests. Nobody has tried it with Claude Duet or Muse yet, and no security professional has reviewed it.

## Choose where it runs

| | At home, through a tunnel | On a rented server |
|---|---|---|
| Alarm near you | Yes | No |
| Contacts | Yes | Yes |
| Monitoring service | Yes, if you turned it on | No, because you could not cancel it with your PIN |
| Works when your computer is off | No | Yes |
| Start it with | `serve` | `serve --contacts-only` |

## Set it up

1. Install Open Mayday and save your contacts on your own computer, as the [README](../README.md#set-it-up) describes. For a rented server, install it there too and copy `.open-mayday/config.json` from your home folder to the same place on the server. That file holds your address and keys, so use a safe way such as `scp`.

2. Make a sign-in code on the machine that will run the relay. Keep it in a password manager.

   ```sh
   node dist/src/cli.js new-code
   ```

3. Start the relay with the public address it will have.

   ```sh
   node dist/src/cli.js serve --url https://mayday.example.com
   ```

4. Send HTTPS traffic to it. The relay listens on `127.0.0.1:8787` only, so something on the same machine has to pass requests on.

   - At home, a tunnel such as [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) works without opening your router: `tailscale funnel 8787`.
   - On a server, [Caddy](https://caddyserver.com) gets the certificate for you:

     ```
     mayday.example.com {
       reverse_proxy 127.0.0.1:8787
     }
     ```

5. In your agent's settings, add a custom connector with the address `https://mayday.example.com/mcp`. A page from your relay opens. Check that it names the right agent and website, then enter your code.

6. If the agent asks before it uses a tool, allow `raise_emergency` and `emergency_status` always. If it can't be allowed in advance, an alert may wait for an answer you can't give.

7. Ask the agent to run a drill.

## Keep it running

Your system has to start the relay again after a restart. On Linux with systemd, use a service with `Restart=always`. Also set `KillMode=process`, or restarting the relay stops an alert that is under way.

Run a drill every few months. If the tunnel, the server or the sign-in stops working, the agent can't raise an alert, and you may not notice.

## Who can get in

- An agent gets in only after someone types your code on your relay's own page.
- An agent that is signed in can raise and cancel alerts, run drills, and see your contacts' names and the labels of your saved places. It can't see your address, phone numbers or keys, and it can't change settings.
- `new-code` makes a new code and signs every agent out at once. Use it if you lose the code or stop using an agent.
- Never type the code on a page that you didn't open yourself, or into a chat.

## Agents that check on you

These agents work while you are away, so they can notice that you went quiet after describing danger. They also read more emails and web pages, which gives strangers more chances to trick them. The [safety notes](../SAFETY.md) explain what a tricked agent can and can't do.
