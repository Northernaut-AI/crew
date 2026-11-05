// Runs before the page is drawn, or a saved theme would flash the other one first. A plain script in a file of its own: the CSP allows no inline script, and a module runs too late.
(() => {
	const COLORS = { dark: "#14161a", light: "#f6f5f1" };
	const root = document.documentElement;
	const saved = () => {
		try {
			const v = localStorage.getItem("crew.theme");
			return v === "light" || v === "dark" ? v : "system";
		} catch {
			return "system";
		}
	};
	function apply(choice) {
		if (choice === "system") delete root.dataset.theme;
		else root.dataset.theme = choice;
		// The phone's status bar is coloured from these, and it does not read the stylesheet.
		for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = COLORS[choice] ?? COLORS[m.media.includes("dark") ? "dark" : "light"];
		for (const b of document.querySelectorAll("[data-theme-choice]")) b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice));
	}
	apply(saved());
	document.addEventListener("DOMContentLoaded", () => apply(saved()));
	document.addEventListener("click", (ev) => {
		const choice = ev.target.closest?.("[data-theme-choice]")?.dataset.themeChoice;
		if (!choice) return;
		try {
			localStorage.setItem("crew.theme", choice);
		} catch {
			// Private mode can refuse: the choice still holds for this page.
		}
		apply(choice);
	});
})();
