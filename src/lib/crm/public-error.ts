/** A sentence safe to show a visitor. Anything else becomes the fallback. */
export function publicErrorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const message = err.message;
  if (message.length < 1 || message.length > 300) return fallback;
  if (message.includes("\n") || message.includes("\r")) return fallback;
  if (message.includes("{") || message.includes("[")) return fallback;
  if (!/^[A-Z]/.test(message)) return fallback;
  const last = message[message.length - 1];
  if (last !== "." && last !== "!" && last !== "?") return fallback;
  return message;
}
