// Path-floor matching. Part of the routing core: no Pi imports.
// Patterns are relative to the repository root: `payments/**` matches `payments/x.py` and
// `payments/a/b.py`, not `src/payments/x.py`. `**` = any folders, `*` = any name part, `?` = one char.

export function globToRegExp(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			re += ".*";
			i++;
			if (glob[i + 1] === "/") i++; // `**/` also matches no folder at all
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}

/** A tool's path, made relative to the repository root (the session's working directory). */
export function repoRelative(path: string, root: string | null): string {
	let p = path.trim().replace(/\\/g, "/");
	if (root) {
		const r = root.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
		if (p.startsWith(r)) p = p.slice(r.length);
	}
	return p.replace(/^(\.\/)+/, "");
}

export function pathMatches(path: string, glob: string, root: string | null): boolean {
	return globToRegExp(glob).test(repoRelative(path, root));
}

/** The fixed folder a pattern starts with: `payments/**` → `payments/`. */
function literalPrefix(glob: string): string {
	const cut = glob.search(/[*?]/);
	return cut === -1 ? glob : glob.slice(0, cut);
}

/**
 * Does free text (task text, a shell command) name a path under the pattern? It looks for the
 * pattern's folder as a path at the start of a word, e.g. `auth/`, `./auth/login.py`, `/repo/auth/x`.
 * Generous on purpose: a false match only costs a stronger model.
 */
export function textMentions(text: string, glob: string): boolean {
	const prefix = literalPrefix(glob);
	if (!prefix) return false;
	const esc = prefix.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(^|[\\s"'\`(=:/])(\\./)?${esc}`, "m").test(text);
}
