import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

const ALLOWED_FIELD_TYPES = new Set(["text", "number", "date", "select", "tag"]);

export async function GET() {
  try {
    const sessionUser = await requireActiveUserSession();
    try {
      const fields = await prisma.crmCustomFieldDefinition.findMany({
        where: { organizationId: sessionUser.organizationId },
        orderBy: { createdAt: "asc" },
      });
      return NextResponse.json({ success: true, fields });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({ success: true, fields: [], schemaReady: false });
      }
      throw err;
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 64) : "";
    const fieldType =
      typeof body.fieldType === "string" && ALLOWED_FIELD_TYPES.has(body.fieldType.trim())
        ? body.fieldType.trim()
        : "text";

    if (!label) {
      return NextResponse.json({ success: false, error: "Field or tag label is required." }, { status: 400 });
    }

    const key =
      typeof body.key === "string" && body.key.trim()
        ? body.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 48)
        : label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);

    if (!key) {
      return NextResponse.json({ success: false, error: "Valid alphanumeric key is required." }, { status: 400 });
    }

    const optionsJson =
      Array.isArray(body.options) && body.options.length > 0
        ? JSON.stringify(body.options.map((o: unknown) => String(o).trim()).filter(Boolean).slice(0, 30))
        : null;

    const created = await prisma.crmCustomFieldDefinition.upsert({
      where: {
        organizationId_key: {
          organizationId: orgId,
          key,
        },
      },
      update: { label, fieldType, optionsJson },
      create: {
        organizationId: orgId,
        key,
        label,
        fieldType,
        optionsJson,
      },
    });

    return NextResponse.json({ success: true, field: created });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, error: "id is required." }, { status: 400 });
    }

    await prisma.crmCustomFieldDefinition.deleteMany({
      where: { id, organizationId: sessionUser.organizationId },
    });

    return NextResponse.json({ success: true, deletedId: id });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
