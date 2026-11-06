/** Hides tokens that git, gh or a model's text may carry (URLs with credentials, GitHub and API tokens, NAME_KEY=value, Bearer values, private keys). */
export function redact(text: string): string {
	return text
		.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "***")
		.replace(/\/\/[^/\s@]+@/g, "//***@")
		// Any case for names that mean a secret. A bare `key` only as an env name, because `primary_key=id` and `--sort-key=x` are ordinary code.
		.replace(/\b([\w-]*(?:token|secret|password|(?:api|access|auth|private|secret)[_-]?key))=(?!=)\S+/gi, "$1=***")
		.replace(/\b([A-Z0-9_]*KEY)=(?!=)\S+/g, "$1=***")
		.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1***")
		.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|[sp]k[-_][A-Za-z0-9_-]{20,}|xox[bp]-[A-Za-z0-9-]{10,})/g, "***");
}

/**
 * Model text going into a PR body. The models read an outside user's report, so their text must not close
 * other issues, ping people, hide content in HTML comments or end our collapsed sections early. Capped at `max` characters.
 */
export function safeMarkdown(text: string, max: number): string {
	let open = text.replace(/&(?:#0*64|#[xX]0*40|commat);/g, "@");
	// Until none is left: removing `<!-- x -->` from `<!<!-- x -->-- y -->` makes a new comment.
	for (let was = ""; was !== open; ) [was, open] = [open, open.replace(/<!--[\s\S]*?(-->|$)/g, "")];
	const out = redact(open)
		.replace(/<\/?details\b[^>]*>/gi, "")
		.replace(/\b((?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+)([\w./-]*#\d+)/gi, "$1`$2`")
		// Broken, not wrapped in backticks: model text can close a code span. A URL stays whole, because a link is no mention;
		// not `//***@name`, which is what redact leaves of text like `(https://x.io)@name`. A code span, a table cell or a quote ends a URL too.
		// ponytail: a scoped package name outside a URL also gets the space; a person can read it, and nobody is pinged.
		.replace(/(https?:\/\/(?!\*\*\*@)[^\s)>\]<`|"']*)|(^|[^A-Za-z0-9])@(?=[A-Za-z0-9])/gi, (_m, url: string | undefined, before: string) => url ?? `${before}@\u200b`)
		.trim();
	return out.length > max ? `${out.slice(0, max)}\n\n_(cut: longer than ${max} characters)_` : out;
}

/** The reviewer's closing "PR summary:" section, split from the review. */
export function splitPrSummary(review: string): { review: string; summary?: string } {
	const lines = review.split(/\r?\n/);
	const at = lines.findIndex((l) => /^\W*PR summary\W*$/i.test(l.trim()));
	if (at < 0) return { review };
	const summary = lines.slice(at + 1).join("\n").trim();
	return { review: lines.slice(0, at).join("\n").trim(), ...(summary ? { summary } : {}) };
}

/** The planner skill ends with `Waiting for "go".`; in CI nobody approves the plan, so that line is dropped. */
export function ciPlan(plan: string): string {
	return plan.replace(/^\s*Waiting for "?go"?\.?\s*$/gim, "").trim();
}
