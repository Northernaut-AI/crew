import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JEV_MAX_CHARS } from "./durable-gate.ts";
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
 * folder when that path is too long for a socket (about 104 bytes on macOS).
 */
export function jevChannelPath(dir: string, platform: NodeJS.Platform = process.platform, id = randomBytes(8).toString("hex")): string {
	if (platform === "win32") return `\\\\.\\pipe\\crew-jev-${id}`;
	const socket = join(dir, `jev-${id}.sock`);
	return Buffer.byteLength(socket) <= 100 ? socket : join(tmpdir(), `crew-jev-${id}.sock`);
}

export interface JevBroker {
	channel: string;
	/** 32 random bytes as hex: the step's hook sends it with each request. */
	token: string;
	close(): Promise<void>;
}

const reply = (socket: Socket, answer: { probability: number } | { error: string }) => socket.end(`${JSON.stringify(answer)}\n`);

/** Starts the step's broker on a new channel (`channel`: tests only). Rejects when the channel cannot be opened (one in use, too). */
export function startJevBroker(dir: string, classify: Classify, o: { channel?: string; timeoutMs?: number } = {}): Promise<JevBroker> {
	const channel = o.channel ?? jevChannelPath(dir);
	const token = randomBytes(32).toString("hex");
	const want = Buffer.from(token);
	const timeoutMs = o.timeoutMs ?? JEV_TIMEOUT_MS;
	const open = new Set<Socket>();
	const server = createServer((socket) => {
		open.add(socket);
		socket.on("close", () => open.delete(socket));
		socket.setEncoding("utf8");
		let buf = "";
		let asked = false;
		socket.setTimeout(timeoutMs + 1000, () => socket.destroy());
		socket.on("error", () => socket.destroy());
		socket.on("data", (d) => {
			if (asked) return;
			buf += d;
			if (Buffer.byteLength(buf) > MAX_JEV_REQUEST) {
				asked = true;
				return reply(socket, { error: "request too large" });
			}
			const nl = buf.indexOf("\n");
			if (nl < 0) return;
			asked = true;
			let req: { token?: unknown; command?: unknown };
			try {
				req = JSON.parse(buf.slice(0, nl));
			} catch {
				return reply(socket, { error: "not a request" });
			}
			const got = Buffer.from(typeof req?.token === "string" ? req.token : "");
			if (got.length !== want.length || !timingSafeEqual(got, want)) return reply(socket, { error: "refused" });
			if (typeof req.command !== "string" || req.command.length > JEV_MAX_CHARS) return reply(socket, { error: "not a command crew sends" });
			void askJev(classify, req.command, timeoutMs).then((probability) => (socket.destroyed ? undefined : reply(socket, probability === undefined ? { error: "no answer" } : { probability })));
		});
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(channel, () => {
			server.off("error", reject);
			server.on("error", () => undefined); // after it listens: a failed connection is that hook's "Jev unavailable", never crew's crash
			const close = () => new Promise<void>((done) => {
				server.close(() => done());
				for (const s of open) s.destroy();
			});
			resolve({ channel, token, close });
		});
	});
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
