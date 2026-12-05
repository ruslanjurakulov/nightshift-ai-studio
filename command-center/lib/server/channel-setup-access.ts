import "server-only";
import { atLeast, requireRole } from "@/lib/auth/roles";
import { getOrgContext } from "@/lib/orgs-server";

/** Keep the two setup entry points in line with create_channel and the OAuth start routes. */
export async function getChannelSetupAccess() {
  const context = await getOrgContext();
  const workspace = context.supported ? context.current : null;
  const canCreate = Boolean(workspace && atLeast(workspace.role, "editor"));
  // YouTube in the default workspace writes platform credentials.
  const canYoutube = workspace?.is_default
    ? (await requireRole("admin")) !== null
    : Boolean(workspace && atLeast(workspace.role, "admin"));
  return { workspace, canCreate, canYoutube, readFailed: context.unavailable === true };
}
