import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { JEV_MAX_CHARS } from "./durable-gate.ts";
import { jevMac } from "./claude-gate.ts";
import { askJev, type Classify, type JevAccess, JEV_TIMEOUT_MS } from "./jev.ts";

/**
 * The Claude Code step's Jev broker (#205, ADR 0022), in crew's own process, so the key never enters the step: a local channel only
 * (a Unix domain socket, a Windows named pipe; never a TCP port), a random token per step, one command per connection. The hook
 * (claude-gate.ts `askJevBroker`) sends `{ token, command }` on one line; the broker answers `{ probability }` or `{ error }`, never the
 * key or what Jev said besides the rating.
 */

/** A request is one command of at most JEV_MAX_CHARS characters, as JSON with the token: this many bytes is more than any can need. */
export const MAX_JEV_REQUEST = 32 * 1024;

/**
 * The channel's path: on Windows a named pipe (`\\.\pipe\crew-jev-<id>`); elsewhere a socket in the step's folder, or in the temp
 * folder, or in `/tmp`, the first whose path fits a socket (about 104 bytes on macOS, where `$TMPDIR` is already long). A socket named
 * `crew-jev-*` is in a shared folder: `startJevBroker` puts it in a private one (#279).
 */
export function jevChannelPath(dir: string, platform: NodeJS.Platform = process.platform, id = randomBytes(8).toString("hex"), temp = tmpdir()): string {
	if (platform === "win32") return `\\\\.\\pipe\\crew-jev-${id}`;
	const fits = (p: string) => Buffer.byteLength(p) <= 100;
	const socket = posix.join(dir, `jev-${id}.sock`);
	const inTemp = posix.join(temp, `crew-jev-${id}.sock`);
	return fits(socket) ? socket : fits(inTemp) ? inTemp : `/tmp/crew-jev-${id}.sock`;
}

export interface JevBroker {
	channel: string;
	/** 32 random bytes as hex: the step's hook sends it with each request. */
	token: string;
	/** Requests with the right token so far, answered or not: the gate log has one `jev` per request the hook made. */
	requests(): number;
	close(): Promise<void>;
}

/**
 * Per step: at most this many requests are rated (then `limit`), at most JEV_IN_FLIGHT at a time (the rest wait in turn: parallel tool
 * calls must not park for nothing), and JEV_CONNECTIONS open. A connection must send its request within JEV_ACCEPT_MS of its accept, and
 * closes at JEV_CONNECTION_MS whatever it waits for (the hook gives up at JEV_HOOK_TIMEOUT_MS, claude-gate.ts).
 */
export const JEV_MAX_REQUESTS = 200;
export const JEV_IN_FLIGHT = 4;
export const JEV_CONNECTIONS = 16;
export const JEV_ACCEPT_MS = 5000;
export const JEV_CONNECTION_MS = 30_000;

/**
 * Starts the step's broker on a new channel (`channel`: tests only). Rejects when the channel cannot be opened (one in use, too). Jev gets
 * its whole `timeoutMs` (JEV_TIMEOUT_MS, as in the durable engine and the Pi gate) from when the request is sent to it, not from the accept.
 * An answer to a request with a nonce carries `mac` (`jevMac`), so the hook knows it came from this broker.
 */
export async function startJevBroker(dir: string, classify: Classify, o: { channel?: string; timeoutMs?: number; acceptMs?: number } = {}): Promise<JevBroker> {
	let channel = o.channel ?? jevChannelPath(dir);
	// A shared folder (the temp folder, /tmp): another local user could pre-create or connect to a socket there, so it gets a folder of its own, mode 0700 (#279, #269).
	let privateDir: string | undefined;
	if (!o.channel && process.platform !== "win32" && posix.basename(channel).startsWith("crew-jev-")) {
		privateDir = await mkdtemp(join(posix.dirname(channel), "crew-jev-"));
		channel = join(privateDir, "jev.sock");
	}
	const dropPrivateDir = () => (privateDir ? rm(privateDir, { recursive: true, force: true }) : Promise.resolve());
	const token = randomBytes(32).toString("hex");
	const want = Buffer.from(token);
	const timeoutMs = o.timeoutMs ?? JEV_TIMEOUT_MS;
	const open = new Set<Socket>();
	let requests = 0;
	let inFlight = 0;
	const waiting: (() => void)[] = [];
	const acquire = () => (inFlight < JEV_IN_FLIGHT ? (inFlight++, Promise.resolve()) : new Promise<void>((r) => waiting.push(r)));
	const release = () => (waiting.length ? waiting.shift()!() : inFlight--);
	const server = createServer((socket) => {
		open.add(socket);
		const accept = setTimeout(() => socket.destroy(), o.acceptMs ?? JEV_ACCEPT_MS);
		const cap = setTimeout(() => socket.destroy(), JEV_CONNECTION_MS);
		socket.on("close", () => (clearTimeout(accept), clearTimeout(cap), open.delete(socket)));
		socket.on("error", () => socket.destroy());
		socket.setEncoding("utf8");
		let buf = "";
		let asked = false;
		let signFor: { nonce: string; command: string } | undefined;
		const reply = (answer: { probability: number } | { error: string }) => {
			const text = "probability" in answer ? String(answer.probability) : answer.error;
			socket.end(`${JSON.stringify(signFor ? { ...answer, mac: jevMac(token, signFor.nonce, signFor.command, text) } : answer)}\n`);
		};
		socket.on("data", (d) => {
			if (asked) return;
			buf += d;
			if (Buffer.byteLength(buf) > MAX_JEV_REQUEST) {
				asked = true;
				return reply({ error: "request too large" });
			}
			const nl = buf.indexOf("\n");
			if (nl < 0) return;
			asked = true;
			clearTimeout(accept);
			let req: { token?: unknown; nonce?: unknown; command?: unknown };
			try {
				req = JSON.parse(buf.slice(0, nl));
			} catch {
				return reply({ error: "not a request" });
			}
			const got = Buffer.from(typeof req?.token === "string" ? req.token : "");
			if (got.length !== want.length || !timingSafeEqual(got, want)) return reply({ error: "refused" });
			if (typeof req.command !== "string" || req.command.length > JEV_MAX_CHARS || typeof req.nonce !== "string" || !/^[0-9a-f]{32}$/.test(req.nonce)) return reply({ error: "not a command crew sends" });
			signFor = { nonce: req.nonce, command: req.command };
			if (++requests > JEV_MAX_REQUESTS) return reply({ error: "limit" });
			const command = req.command;
			void acquire().then(async () => {
				// Past its deadline while it waited: its slot goes to the next one.
				const probability = socket.destroyed ? undefined : await askJev(classify, command, timeoutMs);
				release();
				if (!socket.destroyed) reply(probability === undefined ? { error: "no answer" } : { probability });
			});
		});
	});
	server.maxConnections = JEV_CONNECTIONS;
	return new Promise((resolve, reject) => {
		server.once("error", (e) => void dropPrivateDir().then(() => reject(e)));
		server.listen(channel, () => {
			server.removeAllListeners("error");
			server.on("error", () => undefined); // after it listens: a failed connection is that hook's "Jev unavailable", never crew's crash
			const close = () => new Promise<void>((done) => {
				server.close(() => void dropPrivateDir().then(done));
				for (const s of open) s.destroy();
			});
			resolve({ channel, token, requests: () => requests, close });
		});
	});
}

/**
 * A line for the step's text when the broker got more requests than the gate log shows (a command in the step used the token), or hit
 * its limit. `log`: the gate log's text of this attempt (one `"jev"` per request the hook made); `since`: the requests before it.
 */
export function brokerNote(broker: JevBroker | undefined, log: string, since = 0): string | undefined {
	const asked = (log.match(/"jev":/g) ?? []).length;
	const n = (broker?.requests() ?? 0) - since;
	if (n <= asked && n <= JEV_MAX_REQUESTS) return undefined;
	return `Jev's broker got ${n} request${n === 1 ? "" : "s"} in this step, the gate asked ${asked}${n > JEV_MAX_REQUESTS ? `, and it rated no more after ${JEV_MAX_REQUESTS}` : ""}${n > asked ? ": a command in the step used the broker's token" : ""}.`;
}

/** The step's broker when Jev has a key, or why the step has no Jev: no key, or a channel crew could not open. */
export async function stepBroker(dir: string, jev: JevAccess): Promise<{ broker?: JevBroker; unavailable?: string }> {
	if ("unavailable" in jev) return { unavailable: jev.unavailable };
	try {
		return { broker: await startJevBroker(dir, jev.classify) };
	} catch (e) {
		return { unavailable: `crew could not open its channel (${e instanceof Error ? e.message : String(e)})` };
	}
}
