// Markdown as safe HTML, for the handbook and for text from agents and issues. No DOM access here.
// A relative import: the tests load this file from disk, and the browser from the site's root.
import { CHAPTERS, esc, httpsUrl } from "./render.js";

/** A heading's anchor: the one GitHub makes, so a chapter's links work in both places. */
export const headingId = (text) => text.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-");

function docLink(label, href, chapter) {
	if (/^https?:\/\//.test(href)) return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
	const m = /^(?:([A-Za-z0-9-]+)\.md)?(?:#([\w-]+))?$/.exec(href);
	// Another file of the repo (the panel does not serve it), or anything else: the words alone.
	if (!m || !(m[1] || m[2])) return label;
	return `<a href="#${esc([m[1] ?? chapter, ...(m[2] ? [m[2]] : [])].join("/"))}">${label}</a>`;
}

function inlineMarkdown(text, link) {
	// A bounded label and href: an unclosed [ or ( in a long text must not make this scan the rest of it, once per bracket (#82).
	return text.split(/(`[^`]+`|\*\*.+?\*\*|\*[^*\s][^*\n]*\*|\[[^\]]{1,500}\]\([^)\s]{1,2000}\))/).map((part, i) => {
		if (i % 2 === 0) return esc(part);
		if (part[0] === "`") return `<code>${esc(part.slice(1, -1))}</code>`;
		if (part.startsWith("**")) return `<strong>${inlineMarkdown(part.slice(2, -2), link)}</strong>`;
		if (part[0] === "*") return `<em>${inlineMarkdown(part.slice(1, -1), link)}</em>`;
		const [, label, href] = /^\[(.+)\]\((.+)\)$/.exec(part);
		return link(inlineMarkdown(label, link), href);
	}).join("");
}

/**
 * Markdown as safe HTML: headings, code fences, tables, lists with one nested level, quotes, rules, paragraphs, and inline
 * code, bold, italics and links. All text is escaped. `link` and `heading` decide what links and headings may do; `lineBreak` joins the lines of a paragraph.
 */
function renderMarkdown(md, { link, heading, lineBreak }) {
	const lines = md.split(/\r?\n/);
	const inline = (t) => inlineMarkdown(t, link);
	const cells = (row) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
	const take = (test) => {
		const out = [];
		while (i < lines.length && test(lines[i])) out.push(lines[i++]);
		return out;
	};
	const html = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const head = /^(#{1,6}) (.+)$/.exec(line);
		const list = /^(?:[-*]|(\d+)\.) /.exec(line);
		if (!line.trim()) i++;
		else if (line.startsWith("```")) {
			i++;
			const code = take((l) => !l.startsWith("```"));
			i++;
			html.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
		} else if (head) {
			html.push(heading(head[1].length, head[2], inline(head[2])));
			i++;
		} else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
			html.push("<hr>");
			i++;
		} else if (line.startsWith("|")) {
			const [first, , ...body] = take((l) => l.startsWith("|"));
			const row = (r, tag) => `<tr>${cells(r).map((c) => `<${tag}>${inline(c)}</${tag}>`).join("")}</tr>`;
			html.push(`<div class="table"><table><thead>${row(first, "th")}</thead><tbody>${body.map((r) => row(r, "td")).join("")}</tbody></table></div>`);
		} else if (line.startsWith("> ")) {
			html.push(`<blockquote><p>${inline(take((l) => l.startsWith("> ")).map((l) => l.slice(2)).join(" "))}</p></blockquote>`);
		} else if (list) {
			const item = list[1] ? /^\d+\. / : /^[-*] /;
			const nested = /^\s+(?:[-*]|\d+\.) /;
			const rows = [];
			for (const l of take((x) => item.test(x) || nested.test(x))) {
				if (nested.test(l)) rows.at(-1).nested.push(l.replace(nested, ""));
				else rows.push({ text: l.replace(item, ""), nested: [] });
			}
			const items = rows.map((r) => `<li>${inline(r.text)}${r.nested.length ? `<ul>${r.nested.map((n) => `<li>${inline(n)}</li>`).join("")}</ul>` : ""}</li>`).join("");
			// A code block between steps ends the list, so the next part keeps its number.
			html.push(list[1] ? `<ol start="${esc(list[1])}">${items}</ol>` : `<ul>${items}</ul>`);
		} else {
			// This line first: a line that looks like the start of a block, but is not one, must still move on.
			const first = lines[i++];
			html.push(`<p>${inline([first, ...take((l) => l.trim() && !/^(#{1,6} |```|> |\||[-*] |\d+\. |-{3,}\s*$|\*{3,}\s*$)/.test(l))].join(lineBreak))}</p>`);
		}
	}
	return html.join("\n");
}

/** A handbook chapter: web links and links to other chapters work, and headings have the anchors the chapters link to. */
export const markdownToHtml = (md, chapter = CHAPTERS[0].slug) => renderMarkdown(md, {
	link: (label, href) => docLink(label, href, chapter),
	heading: (n, text, html) => `<h${n} id="${esc(headingId(text.replace(/[`*]/g, "")))}">${html}</h${n}>`,
	lineBreak: " ",
});

/**
 * Text that a model or another person wrote: steps, proposals, issues. Only https links, so it cannot point into the panel.
 * No id on a heading: `# sheet-root` must not take the place of a real part of the page. Levels start below the job page's own.
 * A line break stays, as on GitHub: much of this text is lines, not prose.
 */
export function agentMarkdown(md) {
	const text = String(md ?? "");
	const html = renderMarkdown(text.slice(0, AGENT_MD_MAX), {
		link: (label, href) => (httpsUrl(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label),
		heading: (n, _text, html) => `<h${Math.min(n + 3, 6)}>${html}</h${Math.min(n + 3, 6)}>`,
		lineBreak: "\n",
	});
	// A step's output has no limit, and formatting a long one could freeze the page (#82). The rest is still shown, as escaped text,
	// which takes one pass: a person who approves a plan or starts from an issue reads all of it.
	return text.length > AGENT_MD_MAX ? `${html}\n<p class="muted">Formatting stops after the first ${AGENT_MD_MAX.toLocaleString("en")} of ${text.length.toLocaleString("en")} characters; the rest is shown as plain text.</p>\n<pre class="plain-rest">${esc(text.slice(AGENT_MD_MAX))}</pre>` : html;
}

/** The most of one agent text the panel renders. */
export const AGENT_MD_MAX = 50_000;

/** A Board job's task is the issue's title, then its Markdown body. The first line names the job; a `#7` with no space after it is an issue number, not a heading. */
export function taskParts(task) {
	const [first, ...rest] = String(task ?? "").trim().split(/\r?\n/);
	return { title: first.replace(/^#{1,6} +/, "").replace(/\*\*|`/g, ""), body: rest.join("\n").trim() };
}
