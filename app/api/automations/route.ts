import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  createOrganizationAutomation,
  listOrganizationAutomations,
} from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireActiveUserSession();
    const orgId = user.organizationId;

    const [{ automations, schemaReady }, teamMembers, mediaAssets] = await Promise.all([
      listOrganizationAutomations(orgId),
      prisma.user
        .findMany({
          where: { organizationId: orgId, status: "active" },
          select: { id: true, name: true, email: true, role: true },
          orderBy: { name: "asc" },
        })
        .catch(async () =>
          prisma.user
            .findMany({
              where: { organizationId: orgId },
              select: { id: true, name: true, email: true, role: true },
              orderBy: { name: "asc" },
            })
            .catch(() => [])
        ),
      prisma.mediaAsset
        .findMany({
          where: { organizationId: orgId },
          select: {
            id: true,
            fileName: true,
            mediaType: true,
            mimeType: true,
            folder: true,
            fileSize: true,
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        })
        .catch(() => []),
    ]);

    return NextResponse.json({
      success: true,
      schemaReady,
      automations,
      teamMembers,
      mediaAssets,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid JSON payload." }, { status: 400 });
    }

    const automation = await createOrganizationAutomation(
      user.organizationId,
      user.userEmail,
      body as Record<string, unknown>
    );

    return NextResponse.json(
      {
        success: true,
        automation,
        message: "Automation workflow created successfully.",
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (
      message.includes("required") ||
      message.includes("Invalid") ||
      message.includes("Unsupported") ||
      message.includes("not permitted") ||
      message.includes("cannot be empty") ||
      message.includes("must be")
    ) {
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}
