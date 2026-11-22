// Waiting jobs and folder helpers of the panel page: grouping jobs by folder, and the paths the folder picker shows. Pure; no DOM access. Moved from render.js for its size limit.

/** The server's `next` says a person must act. An archived job (a failed one you cleared, fix round 1 of #228) never does: it stays out of Needs you and the count. */
export const isWaiting = (j) => !j.archived && (j.next === "approve" || j.next === "resume" || j.next === "reject");

/** The folder a job works for: a Board job runs in a worktree, but it belongs to the checkout it came from. */
export const jobFolder = (job) => job.baseRepo ?? job.repo;

export const folderName = (path) => String(path ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/** One group per folder, jobs that wait for you first. Grouped by the full path: two folders can share a name. */
export function groupByFolder(jobs) {
	const groups = new Map();
	for (const j of jobs) {
		const path = jobFolder(j);
		if (!groups.has(path)) groups.set(path, { title: folderName(path), path, jobs: [] });
		groups.get(path).jobs.push(j);
	}
	return [...groups.values()].map((g) => ({ ...g, jobs: [...g.jobs.filter(isWaiting), ...g.jobs.filter((j) => !isWaiting(j))] }));
}

/** Folders to offer: those chosen on this device, then those of past jobs. */
export const recentFolders = (device, past) => [...new Set([...device, ...past])];

/** A path as you would say it: `~/p/app`. A path outside the root stays whole. */
export const tildePath = (path, root) => (path === root ? "~" : path.startsWith(root) && /[\\/]/.test(path[root.length]) ? `~${path.slice(root.length)}` : path);

/** One link per level from the root down to `path`. Each keeps the slashes the server sent. */
export function folderCrumbs(path, root) {
	const crumbs = [{ name: "~", path: root }];
	let end = root.length;
	for (const name of path.slice(root.length).split(/[\\/]/).filter(Boolean)) {
		end = path.indexOf(name, end) + name.length;
		crumbs.push({ name, path: path.slice(0, end) });
	}
	return crumbs;
}

/** The box in the picker takes a path as well as a filter. Returns the absolute path, or null for a filter. */
export function typedPath(text, root) {
	if (/^~([\\/]|$)/.test(text)) return root + text.slice(1);
	return /^([\\/]|[A-Za-z]:[\\/])/.test(text) ? text : null;
}

/** Case does not matter. `of` picks the text to search in. */
export const matchFolders = (items, text, of = (x) => x) => items.filter((x) => of(x).toLowerCase().includes(text.toLowerCase()));
