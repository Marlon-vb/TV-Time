/**
 * "Verify JWT" on a function only proves the caller holds a token Supabase
 * signed, and the app's public anon key is one. Functions meant for
 * signed-in people check that the token belongs to a real user.
 */

// deno-lint-ignore no-explicit-any
type AuthClient = { auth: { getUser(jwt: string): Promise<{ data: { user: any }; error: unknown }> } };

/** The signed-in user's id, or null for the anon key, a bad token or none. */
export async function signedInUserId(req: Request, db: AuthClient): Promise<string | null> {
  const header = req.headers.get("Authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  try {
    const { data, error } = await db.auth.getUser(token);
    return error || !data?.user?.id ? null : String(data.user.id);
  } catch {
    return null;
  }
}
