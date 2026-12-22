/**
 * Read an environment variable under its new name, falling back to the old one.
 *
 * Two extensions derived from the same code have to be able to coexist, and a variable
 * read by both is a collision: whichever is set, both react. The prefix makes them
 * distinct.
 *
 * When both names are set, the new one wins and the old one is announced. That is the
 * only one of the three policies that does not leave somebody guessing: preferring the
 * new silently changes behaviour for anyone who kept the old one, and preferring the old
 * silently disables the new name until they happen to delete it. With twelve variables,
 * a half-finished migration produces a working hybrid, and a working hybrid is one nobody
 * re-reads.
 */
export function envRenamed(
  newName: string,
  oldName: string,
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => console.error(message),
): string | undefined {
  const next = env[newName]?.trim();
  const previous = env[oldName]?.trim();

  if (next) {
    if (previous) {
      warn(
        `[gentle-intercom] ${oldName} is also set and is being ignored in favour of ${newName}; ` +
          `remove ${oldName} to stop this notice.`,
      );
    }
    return next;
  }

  if (previous) {
    warn(`[gentle-intercom] ${oldName} is set under its old name; rename it to ${newName}.`);
    return previous;
  }

  return undefined;
}
