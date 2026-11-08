import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The panel's access token, moved from src/panel/server.ts for its file limit. */
/** The access token: made once (or again with `fresh`, `crew panel --new-token`), stored with mode 0600, never printed again by the server. */
export function loadToken(home: string, fresh = false): string {
	const file = join(home, "panel", "token");
	if (!fresh && existsSync(file)) {
		const t = readFileSync(file, "utf8").trim();
		if (/^[0-9a-f]{48}$/.test(t)) return t;
	}
	mkdirSync(join(home, "panel"), { recursive: true });
	const t = randomBytes(24).toString("hex");
	writeFileSync(file, `${t}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
	return t;
}
