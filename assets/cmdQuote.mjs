/*
 * Shared `cmd.exe` argument quoting.
 *
 * `cmd.exe` re-parses everything after `/c`: a bare path containing `&` can split the command,
 * and `^` is cmd's quoting character. Between double quotes `&`, `|`, `>`, and `<` lose their
 * meaning; doubling every `^` keeps it from escaping the closing quote.
 */

/**
 * Quotes a path so `cmd.exe` cannot re-parse it into a second command.
 * @param argument - A path or URL passed to `cmd /c`.
 * @returns The argument wrapped in double quotes, with every `^` doubled.
 */
export function cmdQuote(argument) {
	return `"${argument.replace(/\^/gu, "^^")}"`;
}
