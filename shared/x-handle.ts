/**
 * X (Twitter) handles. Use normalizeXHandle wherever a charity handle is entered or saved,
 * on the client and the server, so only a real username is ever stored.
 * X's rules: 1 to 15 characters, letters, digits and underscore only.
 */
export type XHandleResult = { ok: true; handle: string } | { ok: false; error: string };

const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/;
const PROFILE_URL = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com(?:\/([^/?#]*))?/i;

export function normalizeXHandle(input: unknown): XHandleResult {
  let value = typeof input === "string" ? input.trim() : "";
  const url = PROFILE_URL.exec(value);
  if (url) value = url[1] ?? "";
  value = value.replace(/^@/, "");

  if (!value) {
    return { ok: false, error: "Enter your X handle, for example julianasfarm." };
  }
  if (HANDLE_PATTERN.test(value)) {
    return { ok: true, handle: value };
  }
  if (/[./:]/.test(value)) {
    return { ok: false, error: "That looks like a website, not an X handle. Enter just the handle, for example julianasfarm." };
  }
  if (value.length > 15) {
    return { ok: false, error: "X handles are at most 15 characters." };
  }
  return { ok: false, error: "X handles can only use letters, numbers and underscores." };
}

/** True when both are valid handles for the same X account (X usernames ignore case). */
export function sameXHandle(a: unknown, b: unknown): boolean {
  const x = normalizeXHandle(a);
  const y = normalizeXHandle(b);
  return x.ok && y.ok && x.handle.toLowerCase() === y.handle.toLowerCase();
}
