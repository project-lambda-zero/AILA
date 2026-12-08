import { fetchIcuHubAccount } from "./icuhub";

/** Return the current interactive user's exact active grant, if one exists. */
export async function currentIcuHubGrantId(): Promise<string | null> {
  const account = await fetchIcuHubAccount();
  if (account.status !== "active") return null;
  if (!account.grantId) {
    throw new Error("The active ICUHUB account did not expose its grant reference. Resync the link and retry.");
  }
  return account.grantId;
}

/** Attach an active grant when available; system/legacy work remains bodiless. */
export async function withOptionalIcuHubGrant<T extends Record<string, unknown>>(body: T): Promise<T & { icuhub_grant_id?: string }> {
  if (typeof body.icuhub_grant_id === "string" && body.icuhub_grant_id.length > 0) return body;
  const grantId = await currentIcuHubGrantId();
  return grantId ? { ...body, icuhub_grant_id: grantId } : body;
}

/** Integration schedules must be enabled only with a validated creator grant. */
export async function requireCurrentIcuHubGrantId(): Promise<string> {
  const grantId = await currentIcuHubGrantId();
  if (!grantId) {
    throw new Error("Link and activate your personal ICUHUB account before creating an integration schedule.");
  }
  return grantId;
}
