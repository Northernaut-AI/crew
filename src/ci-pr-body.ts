/** Hides tokens that git or gh may echo in an error (URLs with credentials, GitHub and API tokens). */
export function redact(text: string): string {
	return text
		.replace(/\/\/[^/\s@]+@/g, "//***@")
		.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})/g, "***");
}

/**
 * Model text going into a PR body. The models read an outside user's report, so their text must not close
 * other issues, ping people, hide content in HTML comments or end our collapsed sections early. Capped at `max` characters.
 */
export function safeMarkdown(text: string, max: number): string {
	const out = redact(text)
		.replace(/<!--[\s\S]*?(-->|$)/g, "")
		.replace(/<\/?details\b[^>]*>/gi, "")
		.replace(/\b((?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+)([\w./-]*#\d+)/gi, "$1`$2`")
		.replace(/(^|[^\w`/])@([A-Za-z0-9][\w-]*)/g, "$1`@$2`")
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
