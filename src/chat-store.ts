import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatEvent } from "./job-events.ts";
import { lockHolder, withJobLock } from "./job-lock.ts";
import { folderKey } from "./settings.ts";
import type { Job } from "./types.ts";

/**
 * The repo-level chat (#265, ADR 0031): `<CREW_HOME>/chats/<hash of folderKey>.jsonl`, append-only, one JSON line per message, in the shape
 * of a job's `ChatEvent`. The file is cut at MAX_BYTES: the oldest lines go, and the cost of each goes first into a `spent` line of its UTC
 * day, so crew's spending cap (src/budget.ts) never loses money. A line that does not parse is skipped. Every write is under the chat lock (`withChatLock`).
 */
export const MAX_BYTES = 256 * 1024;
const KEEP_BYTES = Math.floor(MAX_BYTES * 0.75);

interface Spent { kind: "spent"; day: string; cost: number }
type Line = ChatEvent | Spent;

export const chatsDir = (home: string): string => join(home, "chats");
export const chatFile = (home: string, folder: string): string => join(chatsDir(home), `${createHash("sha256").update(folderKey(folder)).digest("hex").slice(0, 32)}.jsonl`);

function readLines(file: string): Line[] {
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").flatMap<Line>((l) => {
		try {
			const v = JSON.parse(l) as Line;
			const costOk = (c: unknown) => typeof c === "number" && Number.isFinite(c) && c >= 0;
			return v?.kind === "chat" && typeof v.text === "string" && typeof v.time === "string" && (v.cost === undefined || costOk(v.cost)) ? [v] : v?.kind === "spent" && typeof v.day === "string" && costOk(v.cost) ? [v] : [];
		} catch {
			return [];
		}
	});
}

/** The messages of a folder's chat, oldest first. */
export const readChat = (home: string, folder: string): ChatEvent[] => readLines(chatFile(home, folder)).filter((l): l is ChatEvent => l.kind === "chat");

/** Cuts `lines` to KEEP_BYTES from the newest end; what goes leaves its cost in a `spent` line of its day. */
function cut(lines: Line[]): Line[] {
	const size = (l: Line) => JSON.stringify(l).length + 1;
	let total = lines.reduce((n, l) => n + size(l), 0);
	const spent = new Map<string, number>();
	const kept: Line[] = [];
	for (const l of lines) {
		if (l.kind === "spent") spent.set(l.day, (spent.get(l.day) ?? 0) + l.cost);
		else if (total > KEEP_BYTES) {
			total -= size(l);
			if (l.cost) spent.set(l.time.slice(0, 10), (spent.get(l.time.slice(0, 10)) ?? 0) + l.cost);
		} else kept.push(l);
	}
	return [...[...spent].map(([day, cost]): Spent => ({ kind: "spent", day, cost })), ...kept];
}

/**
 * The one write path of a folder's chat file, for a message and for a `spent` line: append, and cut when over MAX_BYTES. The cut rewrites
 * the file, so a writer that is not alone could lose a line: every caller holds the chat lock (`withChatLock`, taken by `askChat`).
 */
function write(home: string, folder: string, line: Line): void {
	mkdirSync(chatsDir(home), { recursive: true });
	const file = chatFile(home, folder);
	appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
	const lines = readLines(file);
	if (lines.reduce((n, l) => n + JSON.stringify(l).length + 1, 0) <= MAX_BYTES) return;
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${cut(lines).map((l) => JSON.stringify(l)).join("\n")}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}

/** Adds a message to a folder's chat. Under the chat lock (`withChatLock`). */
export const appendChat = (home: string, folder: string, message: Omit<ChatEvent, "time" | "kind">, now = new Date()): void => write(home, folder, { time: now.toISOString(), kind: "chat", ...message });

/** Records a cost that has no message to hang on (an answer that could not be saved in its job): a `spent` line of today, which the cap counts. Under the chat lock, as `appendChat`. */
export function appendSpent(home: string, folder: string, cost: number, now = new Date()): void {
	if (cost > 0) write(home, folder, { kind: "spent", day: now.toISOString().slice(0, 10), cost });
}

const CHAT_LOCK = "chat";
export const CHAT_BUSY = "a chat is already answering, try again in a minute (a crashed chat's lock goes stale after about 30 s)";
const answering = new Set<string>();

/**
 * Runs `work` as the only chat of this crew home (#303, ADR 0031): the lock file `<CREW_HOME>/chats/chat.lock` (the job lock's file lock,
 * src/job-lock.ts: kept fresh by its holder, taken over when its beat stopped after a crash), shared by `crew chat` and the panel's chats.
 * A second chat, in this process or another, gets CHAT_BUSY and nothing runs. Any other failure to take the lock is thrown as it is.
 */
export async function withChatLock<T>(home: string, work: () => Promise<T>): Promise<T> {
	if (answering.has(home)) throw new Error(CHAT_BUSY); // the job lock lets a nested call of the same process through
	answering.add(home);
	let ran = false;
	try {
		mkdirSync(chatsDir(home), { recursive: true });
		return await withJobLock(chatsDir(home), CHAT_LOCK, () => {
			ran = true;
			return work();
		});
	} catch (e) {
		if (!ran && lockHolder(chatsDir(home), CHAT_LOCK) !== undefined) throw new Error(CHAT_BUSY);
		throw e;
	} finally {
		answering.delete(home);
	}
}

/**
 * Every folder chat as a job-shaped record that `spentSince` reads (`events` with a cost, and a `spent` line as one event at the start of its
 * day), so crew's spending cap counts a repo-level chat as it counts a job's.
 */
export function chatSpend(home: string): Pick<Job, "id" | "steps" | "events">[] {
	const dir = chatsDir(home);
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => ({
		id: `chat:${f}`,
		steps: [],
		events: readLines(join(dir, f)).map((l): ChatEvent => (l.kind === "spent" ? { time: `${l.day}T00:00:00.000Z`, kind: "chat", from: "crew", text: "", cost: l.cost } : l)),
	}));
}
