import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { revokeTeamInvite } from "@/lib/team";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/team/invites/[id]
 * Revokes a pending team invitation belonging to the caller's organization.
 */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const result = await revokeTeamInvite({
      organizationId: sessionUser.organizationId,
      actorUserId: sessionUser.userId,
      actorRole: sessionUser.userRole,
      inviteId: id,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.statusCode }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleAuthError(error);
  }
}
