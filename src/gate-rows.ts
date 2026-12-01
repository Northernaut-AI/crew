/**
 * The permission gate's command rules as Settings shows them (#278, ADR 0029): a pinned copy of northernaut-pi's `DANGEROUS` and
 * `OUTBOUND` patterns, each with the reason a person reads. Crew shows them read-only and locked: the gate decides, whatever crew sends.
 * `tests/ci.test.ts` fails when a pattern differs from the gate's copy in tests/fixtures/gate-rules.ts, as it does for `DEFAULT_TIER2`.
 */

/** A gate pattern as written (`RegExp.toString()`), and why the gate refuses it. */
export interface GateRow {
	pattern: string;
	reason: string;
}

/** The gate's `DANGEROUS`, in its order: refused before any allowed list or grant, so no setting of crew lets one through. */
export const GATE_DANGEROUS: readonly GateRow[] = [
	{ pattern: String.raw`/(?<![\w.-]|(?:^|[\s;&|(])git\s+)rm(\.exe)?\s+(.*\s)?(-[a-z]*[rf]|--[rf])/i`, reason: "rm -r or rm -f deletes files and folders" },
	{ pattern: String.raw`/\bgit(?:[ \t]+|-)rm(?![ \t]+(?:(?:-[rfqn]+|--(?:quiet|ignore-unmatch|dry-run|sparse|force|recursive)|(?!-)[^ \t\n#<>;&|()$\`'"\\{}*?[\]~]+)[ \t]+)*--cached(?:[ \t]+(?:--cached|-[rfqn]+|--(?:quiet|ignore-unmatch|dry-run|sparse|force|recursive)|(?!-)[^ \t\n#<>;&|()$\`'"\\{}*?[\]~]+))*(?:[ \t]+--(?:[ \t]+[^ \t\n#<>;&|()$\`'"\\{}*?[\]~]+)*)?[ \t]*(?:\n|$))[ \t]+(.*[ \t])?(-[a-z]*[rf]|--[rf])/i`, reason: "git rm -r or -f deletes files and folders (not a plain git rm --cached)" },
	{ pattern: String.raw`/\bfind\b.*\s-(delete|exec(dir)?\s)/i`, reason: "find -delete or -exec deletes or runs a program on every match" },
	{ pattern: String.raw`/\b(shred|wipefs|mkfs)\b|\bdd\s+if=/i`, reason: "wipes or formats a disk or a file" },
	{ pattern: String.raw`/\bxargs\b.*\brm\b/i`, reason: "xargs rm deletes what it is given" },
	{ pattern: String.raw`/\b(rmdir|del|rd)\s+\/s\b/i`, reason: "deletes a folder tree on Windows" },
	{ pattern: String.raw`/\bRemove-Item\b/i`, reason: "PowerShell's delete" },
	{ pattern: String.raw`/\b(sudo|doas)\b/i`, reason: "sudo or doas runs as another user" },
	{ pattern: String.raw`/\b(chmod|chown)\b.*777/i`, reason: "opens file permissions to everyone" },
	{ pattern: String.raw`/\bgit\s+push\b.*(--force|\s-f\b|--force-with-lease|--delete|\s:)/i`, reason: "a forced or deleting push rewrites or removes remote history" },
	{ pattern: String.raw`/\bgit\s+push\b.*\b(main|master)\b/i`, reason: "a push to main or master" },
	{ pattern: String.raw`/\bgit\s+reset\s+--hard\b/i`, reason: "discards uncommitted work" },
	{ pattern: String.raw`/\bgit\s+clean\s+-[a-z]*f/i`, reason: "deletes untracked files" },
	{ pattern: String.raw`/\bgit\s+branch\s+-D\b/i`, reason: "force-deletes a branch" },
	{ pattern: String.raw`/\bgit\s+checkout\s+(--\s+)?\.(\s|$)/i`, reason: "discards every uncommitted change" },
	{ pattern: String.raw`/\bgit\s+(restore|stash\s+(drop|clear)|filter-branch|filter-repo)\b/i`, reason: "discards work or rewrites history" },
	{ pattern: String.raw`/\bsupabase\s+db\s+(reset|push)\b/i`, reason: "changes or resets a database" },
	{ pattern: String.raw`/\b(drop|truncate)\s+(table|database|schema)\b/i`, reason: "destroys database data" },
	{ pattern: String.raw`/\bnpm\s+publish\b|\bbun\s+publish\b/i`, reason: "publishes a package" },
	{ pattern: String.raw`/\b(vercel|railway|eas)\b.*\b(deploy|submit|up|--prod)\b/i`, reason: "deploys to production" },
];

/** The gate's `OUTBOUND`: a crew step may never send work outside; crew pushes after a person approves. */
export const GATE_OUTBOUND: readonly GateRow[] = [
	{ pattern: String.raw`/\b(curl|wget)\b.*(\s-X\s*["']?(POST|PUT|PATCH|DELETE)|\s--request(?:=|\s+)["']?(POST|PUT|PATCH|DELETE)|\s(-d|--data\S*|--json|-F|--form\S*|--upload-file|-T|--post-data|--post-file)(\s|=|$))/i`, reason: "curl or wget that sends data" },
	{ pattern: String.raw`/\b(Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b.*-Method\s+["']?(Post|Put|Patch|Delete)/i`, reason: "PowerShell web request that sends data" },
	{ pattern: String.raw`/\b(npm|bun|pnpm|yarn)\s+publish\b/i`, reason: "publishes a package" },
	{ pattern: String.raw`/\b(vercel|railway|eas|netlify|fly|flyctl|wrangler|heroku|firebase)\b/i`, reason: "a deploy tool" },
	{ pattern: String.raw`/\bssh\b|\bscp\b|\bsftp\b|\brsync\b.*:/i`, reason: "reaches another machine" },
];

/** Rows the gate enforces by its own code, not by one pattern: shown with their pinned reason, locked (northernaut-pi ADR 0004 and the credential rules). */
export const GATE_OTHER: readonly { id: string; pattern: string; reason: string }[] = [
	{ id: "gate-outside", pattern: "a path outside the project", reason: "a command that names a place outside the project (or builds one from a variable) is refused" },
	{ id: "gate-secrets", pattern: "environment and credential reads", reason: "printenv, .env files, ~/.git-credentials and a git config with a token are refused before any allowed list or grant" },
	{ id: "gate-state", pattern: "crew's own state", reason: "the panel token, settings, job and run files are off limits to every step" },
	{ id: "gate-tier2", pattern: "the gate's own Tier 2 rules", reason: "risk-map.yml, .pi/** and product-pack.yml can never be changed by a step" },
	{ id: "gate-person", pattern: "crew commands for a person", reason: "crew approve, merge, run and the other person-only commands are blocked for a step" },
];
