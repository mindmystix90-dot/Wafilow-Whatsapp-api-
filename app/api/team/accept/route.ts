import { NextRequest, NextResponse } from "next/server";
import { validateTeamInviteToken, acceptTeamInvite } from "@/lib/team";
import { sanitizeErrorForClient } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/team/accept?token=...
 * Validates a workspace invitation token for display on `/invite/[token]`.
 */
export async function GET(req: NextRequest) {
  try {
    const token = new URL(req.url).searchParams.get("token") || "";
    const result = await validateTeamInviteToken(token);
    if (!result.valid) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }
    return NextResponse.json({ success: true, invite: result.invite });
  } catch (error) {
    console.error("[Team Invite GET Error]:", error);
    return NextResponse.json(
      { success: false, error: sanitizeErrorForClient(error) },
      { status: 500 }
    );
  }
}

/**
 * POST /api/team/accept
 * Accepts a workspace invitation, creates the user account, and marks the invite used atomically.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const token = typeof body.token === "string" ? body.token : "";
    const name = typeof body.name === "string" ? body.name : "";
    const password = typeof body.password === "string" ? body.password : "";

    const result = await acceptTeamInvite({ rawToken: token, name, password });
    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.statusCode }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Invitation accepted! You can now sign in to your workspace.",
        user: { email: result.user.email, role: result.user.role },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("[Team Invite POST Error]:", error);
    return NextResponse.json(
      { success: false, error: sanitizeErrorForClient(error) },
      { status: 500 }
    );
  }
}
