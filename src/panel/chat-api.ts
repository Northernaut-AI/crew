import { readChat } from "../chat-store.ts";
import { isLocalPath } from "../settings.ts";

/** GET /api/chat?repo=<folder> (#265, ADR 0031): a folder's chat, oldest first, after the panel's token checks. A thread's chat is in its job (`GET /api/jobs/<id>`, `events`). Undefined: another path. */
export function chatApi(method: string | undefined, path: string, params: URLSearchParams, home: string): { status: number; body: unknown } | undefined {
	if (method !== "GET" || path !== "/api/chat") return undefined;
	const repo = params.get("repo");
	return repo && isLocalPath(repo) ? { status: 200, body: { messages: readChat(home, repo) } } : { status: 400, body: { error: "repo must be an absolute local path without .." } };
}
