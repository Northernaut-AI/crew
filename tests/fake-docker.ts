import type { DockerCli } from "../src/sandbox.ts";

/** A fake `docker` CLI: records every call and keeps container state (name -> running). */
export class FakeDocker implements DockerCli {
	calls: string[][] = [];
	available = true;
	containers = new Map<string, boolean>();
	/** What `docker exec` exits with (a test command run in the container). */
	execCode = 0;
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
