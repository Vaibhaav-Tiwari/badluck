/** The user asked for something that does not work. Shown without a stack trace; exit code 2. */
export class UsageError extends Error {
  override name = "UsageError";
}
