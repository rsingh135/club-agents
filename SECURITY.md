# Security policy

Club Agents runs AI coding agents on your machine and lets a browser tab approve what they do, so
security reports are very welcome.

## Supported versions

Club Agents is pre-1.0. Only the latest release (and `main`) receives security fixes.

## Reporting a vulnerability

**Please do not open a public issue.** Report privately through GitHub:
**Security → Report a vulnerability** on this repository
([private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

Include what you can of:

- the affected version or commit, OS and Node version
- steps to reproduce, or a proof of concept
- the impact as you understand it (what an attacker can read, run or change)

You can expect an acknowledgement within 7 days and a status update at least every 14 days until
it is resolved. Once a fix is released we publish a GitHub security advisory and credit you, unless
you prefer to stay anonymous.

## Threat model

What Club Agents defends, so you can tell a vulnerability from expected behaviour.

**In scope** (please report):

- Another website, or another user on the same machine, reaching the hub: it listens on
  `127.0.0.1` only, checks the `Host` header (DNS rebinding) and the WebSocket `Origin`, and
  requires the per-launch token, stored in a `0600` file under a `0700` data directory.
- Approving or answering a permission request without the user doing it, or a timeout, crash or
  reconnect that resolves one as allowed.
- An agent reading or writing files outside its project folder through the hub's ACP `fs/*`
  methods (symlinks included).
- Script injection into the web app from agent output, tool calls, diffs, names or registry data.
- Command injection through spawn requests, or launching anything that is not a catalog entry.
- Installing a registry binary that does not match its published SHA-256, or extracting outside
  its install directory.

**Out of scope** (by design):

- What an agent does with its own process. Agents run as you, with your permissions; Club Agents
  shows and relays their permission requests but is not a sandbox. Agents that do their own file
  or shell access are only as contained as the agent itself makes them.
- Trusting the [ACP registry](https://agentclientprotocol.com) and npm: an agent kind runs code
  its publisher ships. The first launch of each kind asks for confirmation for this reason.
- Local processes running as your user. They can already read the token file, the database and
  the logs.
- Denial of service against the local hub.
