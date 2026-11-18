import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DockerCli } from "../src/sandbox.ts";
import { tempDir } from "./helpers/temp.ts";

/**
 * Pi's folder with northernaut-pi installed, its permission gate and sandbox-bash on disk, so crew has its proof that a step's bash runs
 * in the container (`sandboxBashProven`, #186 review C1). `entry`: the package entry in Pi's settings (default: the whole package).
 */
export function sandboxPi(entry: unknown = "git:github.com/Northernaut-AI/northernaut-pi"): string {
	const pi = tempDir("crew-sandbox-pi-");
	const root = join(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi", "extensions");
	mkdirSync(root, { recursive: true });
	for (const f of ["permission-gate.ts", "sandbox-bash.ts"]) writeFileSync(join(root, f), "");
	writeFileSync(join(root, "..", "package.json"), JSON.stringify({ name: "northernaut-pi" })); // the gate's package by its name, as the real one has it (#309)
	writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [entry] }));
	return pi;
}

/** Runs `fn` with `pi` as Pi's folder and a command named pi (in a folder that does not exist: nothing runs it), then puts the environment back. */
export async function withSandboxPi<T>(fn: () => T | Promise<T>, pi = sandboxPi()): Promise<T> {
	const was = { dir: process.env.PI_CODING_AGENT_DIR, cmd: process.env.CREW_PI };
	process.env.PI_CODING_AGENT_DIR = pi;
	process.env.CREW_PI = join(pi, "no-bin", "pi");
	try {
		return await fn();
	} finally {
		for (const [k, v] of [["PI_CODING_AGENT_DIR", was.dir], ["CREW_PI", was.cmd]] as const) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

/** A fake `docker` CLI: records every call and keeps container state (name -> running). */
export class FakeDocker implements DockerCli {
	calls: string[][] = [];
	available = true;
	containers = new Map<string, boolean>();
	/** What `docker exec` exits with (a test command run in the container). */
	execCode = 0;
	/** What the default sandbox's write probe in /work exits with (#186 review I3): 1 is a container that cannot write the folder. */
	writeProbeCode = 0;
	/** Whether `docker image inspect` finds the image (else `docker run` would pull it first). */
	hasImage = true;
	async run(args: string[]) {
		this.calls.push(args);
		const out = (code: number, stdout = "", stderr = "") => ({ code, stdout, stderr });
		if (args[0] === "info") return this.available ? out(0, "27.3.1\n") : out(1, "", "Cannot connect to the Docker daemon");
		if (args[0] === "inspect") {
			const running = this.containers.get(args[3]);
			return running === undefined ? out(1, "", "No such object") : out(0, `${running}\n`);
		}
		if (args[0] === "rm") {
			this.containers.delete(args[2]);
			return out(0);
		}
		if (args[0] === "run") {
			const name = args[args.indexOf("--name") + 1];
			if (this.containers.has(name)) return out(125, "", "Conflict. The container name is already in use");
			this.containers.set(name, true);
			return out(0, "abc123\n");
		}
		if (args[0] === "ps") {
			const prefix = args[args.indexOf("--filter") + 1].replace(/^name=\^/, "");
			return out(0, [...this.containers.keys()].filter((n) => n.startsWith(prefix)).join("\n"));
		}
		if (args[0] === "image") return this.hasImage ? out(0, "sha256:abc\n") : out(1, "", "Error: No such image");
		if (args[0] === "exec" && args.at(-1)?.includes(".crew-probe.")) return this.containers.get(args[3]) ? out(this.writeProbeCode, "", this.writeProbeCode ? "mktemp: failed to create file via template '/work/.crew-probe.XXXXXX': Permission denied" : "") : out(1, "", "No such container");
		if (args[0] === "exec") return this.containers.get(args[args.indexOf("-w") + 2]) ? out(this.execCode, "tests ran\n") : out(1, "", "No such container");
		return out(1, "", "unknown command");
	}
	running(): string[] {
		return [...this.containers].filter(([, r]) => r).map(([n]) => n);
	}
	count(cmd: string): number {
		return this.calls.filter((c) => c[0] === cmd).length;
	}
}
