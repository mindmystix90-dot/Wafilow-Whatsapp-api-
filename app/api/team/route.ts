import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  listWorkspaceTeam,
  createTeamInvite,
  canManageWorkspaceTeam,
  normalizeWorkspaceRole,
} from "@/lib/team";

export const dynamic = "force-dynamic";

/**
 * GET /api/team
 * Lists active/suspended workspace members, pending invites, and seat usage for the caller's organization.
 */
export async function GET() {
  try {
    const sessionUser = await requireActiveUserSession();
    const summary = await listWorkspaceTeam(sessionUser.organizationId);

    return NextResponse.json({
      success: true,
      currentUser: {
        id: sessionUser.userId,
        email: sessionUser.userEmail,
        role: sessionUser.userRole,
        workspaceRole: normalizeWorkspaceRole(sessionUser.userRole),
        canManageTeam: canManageWorkspaceTeam(sessionUser.userRole),
      },
      ...summary,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * POST /api/team
 * Creates a secure, expiring workspace invitation with SHA-256 hashed token storage.
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const body = await req.json().catch(() => ({}));
    const email = typeof body.email === "string" ? body.email : "";
    const role = typeof body.role === "string" ? body.role : "agent";

    const originUrl =
      process.env.NEXTAUTH_URL ||
      req.headers.get("origin") ||
      new URL(req.url).origin;

    const result = await createTeamInvite({
      organizationId: sessionUser.organizationId,
      actorUserId: sessionUser.userId,
      actorRole: sessionUser.userRole,
      email,
      role,
      originUrl,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.statusCode }
      );
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleAuthError(error);
  }
}
