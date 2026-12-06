import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { updateTeamMemberRole, removeTeamMember } from "@/lib/team";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/team/[memberId]
 * Updates a workspace member's role (admin or agent).
 */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ memberId: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { memberId } = await context.params;
    const body = await req.json().catch(() => ({}));
    const role = typeof body.role === "string" ? body.role : "";

    const result = await updateTeamMemberRole({
      organizationId: sessionUser.organizationId,
      actorUserId: sessionUser.userId,
      actorRole: sessionUser.userRole,
      memberId,
      newRole: role,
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

/**
 * DELETE /api/team/[memberId]
 * Removes/suspends a workspace member and unassigns their active conversations.
 */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ memberId: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { memberId } = await context.params;

    const result = await removeTeamMember({
      organizationId: sessionUser.organizationId,
      actorUserId: sessionUser.userId,
      actorRole: sessionUser.userRole,
      memberId,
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
