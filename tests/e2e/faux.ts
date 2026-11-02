// Pi extension for crew's end-to-end tests: two fake vendors (fauxa, fauxb) that answer from a script.
// Loaded from $PI_CODING_AGENT_DIR/extensions/. Script: JSON file at CREW_FAUX_SCRIPT, queue per CREW_ROLE.
import { readFileSync } from "node:fs";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Reply = { text: string } | { tool: string; args: Record<string, unknown> };

export default function (pi: ExtensionAPI) {
	const script = JSON.parse(readFileSync(process.env.CREW_FAUX_SCRIPT ?? "", "utf8")) as Record<string, Reply[]>;
	const queue = script[process.env.CREW_ROLE ?? ""] ?? [];
	const core = createFauxCore({ api: "faux", provider: "faux", models: [{ id: "m1" }] });
	core.setResponses(queue.map((r) => ("tool" in r ? fauxAssistantMessage(fauxToolCall(r.tool, r.args), { stopReason: "toolUse" } as never) : fauxAssistantMessage(r.text))));
	for (const provider of ["fauxa", "fauxb"]) {
		pi.registerProvider(provider, {
			baseUrl: "http://faux.invalid",
			apiKey: "faux",
			api: "faux" as never,
			streamSimple: core.streamSimple as never,
			models: [{ id: "m1", name: "faux", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }] as never,
		});
	}
}
