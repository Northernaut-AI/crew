import { resolve } from "node:path";
import { folderRefusal } from "../chat.ts";
import { readChat } from "../chat-store.ts";
import { isLocalPath } from "../settings.ts";
import { Store } from "../store.ts";

/** GET /api/chat?repo=<folder> (#265, ADR 0031): a folder's chat, oldest first, after the panel's token checks. A thread's chat is in its job (`GET /api/jobs/<id>`, `events`). Undefined: another path. */
export function chatApi(method: string | undefined, path: string, params: URLSearchParams, home: string): { status: number; body: unknown } | undefined {
	if (method !== "GET" || path !== "/api/chat") return undefined;
	const repo = params.get("repo");
	return repo && isLocalPath(repo) ? { status: 200, body: { messages: readChat(home, repo) } } : { status: 400, body: { error: "repo must be an absolute local path without .." } };
}

/**
 * `POST /api/actions` with `{ action: "chat", repo }` (#303): a folder crew would refuse (not known, not the top folder of a git repo) is
 * refused here, before the run starts, so the chat box shows the reason (a 400 error) and not only the run log. Returns the request as it is, or throws.
 */
export function chatChecked<T extends Record<string, unknown>>(home: string, body: T): T {
	if (body.action === "chat" && typeof body.repo === "string" && isLocalPath(body.repo)) {
		const refused = folderRefusal(new Store(home), resolve(body.repo));
		if (refused) throw new Error(refused);
	}
	return body;
}
