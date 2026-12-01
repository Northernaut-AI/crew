# 0051. A browser for the reviewer, inside the job's sandbox

Date: 2026-11-30
Status: Accepted (design); the implementation follows in its own PR (#196)
Deciders: Furkan (#196: 1B, 2B)

## Context
A reviewer reads the diff and runs the tests, but it cannot see a UI change. A browser on a local dev server would let it check one (#196, phase 3 of #172). The risk: a page that the worker's own code serves can run JavaScript that fetches any origin, so a URL allowlist alone does not stop data from leaving the machine. Two facts limit the design:

- ADR 0021: the Claude Code engine refuses a job with a sandbox, because its hook cannot move Bash into the container. A browser that must stay inside the sandbox therefore cannot run on that engine today.
- ADR 0008 and #186: the Pi engine already runs a job's `bash` inside a per-job Docker container with no network (`src/sandbox.ts`, northernaut-pi `sandbox-bash`).

The owner's decisions on #196 (2026-11-30): start now (1B; the gate work of #273, PRs #376 and #377, is merged), and the reviewer only, at first (2B).

## Decision
The reviewer of a Pi-engine job that runs in the sandbox may use a browser, with these limits:

1. **Where it runs.** Playwright MCP runs inside the job's container (`docker exec -i`), never on the host. The container has no network, so the page can reach only the container itself: the dev server the reviewer starts there with `bash`.
2. **What it is.** `@playwright/mcp` at a pinned version, with headless Chromium, in a crew browser image pinned by digest. Docker pulls the image before the container starts; the container itself never downloads anything.
3. **Which tools.** Allowed by name: navigate, snapshot, click, type, console messages, network requests, screenshot. Refused: run code and evaluate, file upload, PDF save, install, and any tool not on the list. Crew passes the list to Playwright MCP and also keeps it in the reviewer's tool list, so a new Playwright tool is off until this ADR names it.
4. **Which URL.** Only `http://localhost:<port>`, where `<port>` is the one dev-server port in `.crew.json` (`devServer.port`). With no port, the reviewer gets no browser.
5. **Which role.** The reviewer only. The worker may follow later, in its own ADR, after the reviewer's runs show the limits hold.
6. **Which engine.** Pi only. A job on the Claude Code engine keeps the reviewer without a browser, and the job page says why (ADR 0021). A sandbox for that engine is a separate decision.
7. **Where files go.** Screenshots and traces stay in the container's `/tmp`, outside `/work`, so nothing the browser writes reaches the commit.

## Options considered
- Option A: Playwright MCP on the host with an origin allowlist. Rejected: the served page's JavaScript can still reach any origin from the host.
- Option B (chosen): Playwright MCP inside the no-network sandbox. The network limit comes from the container, not from a list a page can work around.
- Option C: a browser for the worker and the reviewer at once. Rejected for now (decision 2B): two roles to secure and test, and the worker edits code.
- Do nothing: UI changes keep reaching the person with no check that the page renders.

## Consequences
- The implementation PR must show, with tests: no network from the page (a fetch to an outside origin fails), the refused tools are refused, a URL other than the dev-server port is refused, and nothing in `/work` changes because of the browser.
- northernaut-pi's gate must know the allowed browser tool names. That change is Tier 2 there, and it moves together with crew's pin.
- The macOS check runs on the maintainer's Mac (Docker Desktop); the Linux and Windows checks run on the maintainers' machines (#378).
- To verify before building: how a Pi step loads a per-step MCP server while the sandbox keeps Pi from reading the project's `.pi/mcp.json` (#186), and the size of the browser image.
