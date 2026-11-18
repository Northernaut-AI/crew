import { isIP } from "node:net";

/** The address in one spelling: no brackets, and IPv6 as URL writes it. */
function canonical(host: string): string {
	const bare = host.replace(/^\[|\]$/g, "");
	return isIP(bare) === 6 ? new URL(`http://[${bare}]`).hostname.slice(1, -1) : bare;
}

export function isLoopback(host: string): boolean {
	const h = canonical(host);
	return h === "localhost" || h === "::1" || (isIP(h) === 4 && h.startsWith("127."));
}

/** A bind address that means every network on the machine. */
export function isWildcard(host: string): boolean {
	return ["0.0.0.0", "::", "::ffff:0:0"].includes(canonical(host));
}

/** Tailscale's ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. Its tunnel encrypts what plain http does not. */
function isTailscale(host: string): boolean {
	const h = canonical(host);
	if (isIP(h) === 6) return h.startsWith("fd7a:115c:a1e0:");
	if (isIP(h) !== 4) return false;
	const [a, b] = h.split(".").map(Number);
	return a === 100 && b >= 64 && b <= 127;
}

/** Why the panel must not listen on `host` with these options, or undefined if it may. */
export function hostProblem(host: string, o: { insecureHttp?: boolean; allowPlain?: boolean } = {}): string | undefined {
	if (isWildcard(host)) return `--host ${host} listens on every network. Name one address.`;
	if (o.allowPlain && !isLoopback(host)) return "--allow-plain works only on this machine: it cannot be used with --host. The token would be enough to run agents with no permission gate.";
	if (!isLoopback(host) && !isTailscale(host) && !o.insecureHttp) return `--host ${host} sends the panel token as clear text. Use a Tailscale address, or add --insecure-http if you accept that.`;
	return undefined;
}
