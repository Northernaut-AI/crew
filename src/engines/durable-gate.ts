/**
 * The northernaut-pi permission gate (extensions/permission-gate.ts) as a pure decision, for DurableEngine's
 * `beforeTool` hook. Same order, minus Jev: anything the gate would ask Jev about is blocked, since a crew step
 * has no UI to confirm. Every reason matches crew's GATE_BLOCK (src/engine.ts).
 */

/** The parts of northernaut-pi `extensions/lib/gate-rules.ts` the gate uses. */
export interface GateRules {
	isOutbound(command: string): boolean;
	isDangerous(command: string): boolean;
	isReadOnly(command: string): boolean;
	tier2PathsInCommand(cwd: string, command: string): string[];
	isTier2Path(cwd: string, raw: string): string | undefined;
	isAllowedCommand(command: string, allowed: string[]): boolean;
}

export interface GateInput {
	tool: string;
	command?: string;
	path?: string;
	cwd: string;
	role: string;
	allowedCommands?: string[];
}

const ask = (title: string, detail: string) => ({ block: true as const, reason: `${title} (blocked: no UI to confirm): ${detail}` });

export function gateDecision(input: GateInput, rules: GateRules): { block: true; reason: string } | undefined {
	const { tool, cwd, role } = input;
	if (tool === "bash" || tool === "powershell") {
		const command = input.command ?? "";
		if (rules.isOutbound(command)) return { block: true, reason: `crew ${role} may not send work outside (the crew pushes after a human approves): ${command}` };
		if (rules.isDangerous(command)) return ask("Dangerous command", command);
		if (rules.isReadOnly(command)) return undefined;
		const tier2 = rules.tier2PathsInCommand(cwd, command);
		if (tier2.length) return ask(`Command touches Tier 2 or unchecked path(s): ${tier2.join(", ")}`, command);
		if (rules.isAllowedCommand(command, input.allowedCommands ?? [])) return undefined;
		return ask("Unchecked command", command);
	}
	if (tool === "edit" || tool === "write") {
		if (!input.path) return ask("File change with no path", tool);
		const hit = rules.isTier2Path(cwd, input.path);
		if (hit) return ask("Tier 2 file", hit);
	}
	return undefined;
}

/** The gate's reason for a Tier 2 refusal, for a file change or a command: `Tier 2 file (blocked: no UI to confirm): <path>` (#99). */
const TIER2_BLOCK = /Tier 2[^\n]*?\(blocked: no UI to confirm\):\s*([^\n]+)/;
export const tier2Refused = (reason: string): string | undefined => TIER2_BLOCK.exec(reason)?.[1].trim().slice(0, 120);
