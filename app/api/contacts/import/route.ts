import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { parseCsvContacts, serializeContactTags, serializeCustomFieldsJson } from "@/lib/crm";
import { dispatchAutomationEvent } from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const csvText = typeof body.csvText === "string" ? body.csvText : "";
    const defaultCountryDialCode =
      typeof body.defaultCountryDialCode === "string" ? body.defaultCountryDialCode.trim() : undefined;
    const duplicateMode = body.duplicateMode === "update" ? "update" : "skip";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(body.environment || "production");
    } catch {
      environment = "production";
    }

    if (!csvText.trim()) {
      return NextResponse.json({ success: false, error: "CSV content cannot be empty." }, { status: 400 });
    }

    const parsed = parseCsvContacts(csvText, defaultCountryDialCode);
    if (parsed.validRows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.errors[0]?.error || "No valid contact rows found in CSV.",
          errors: parsed.errors,
        },
        { status: 400 }
      );
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedDuplicateCount = 0;
    let crossTenantConflictCount = 0;
    const rowErrors = [...parsed.errors];

    for (const row of parsed.validRows) {
      const existing = await prisma.contact.findUnique({
        where: { phoneNumber: row.phoneDigits },
        select: { id: true, organizationId: true, environment: true },
      });

      if (existing && existing.organizationId && existing.organizationId !== orgId) {
        crossTenantConflictCount += 1;
        rowErrors.push({
          rowNumber: row.rowNumber,
          phone: row.phoneE164,
          error: "Skipped: phone number belongs to another organization.",
        });
        continue;
      }

      if (existing) {
        if (duplicateMode === "skip") {
          skippedDuplicateCount += 1;
          continue;
        }
        await prisma.contact.update({
          where: { id: existing.id },
          data: {
            name: row.name,
            ...(row.email ? { email: row.email } : {}),
            ...(row.company ? { company: row.company } : {}),
            ...(row.tags.length > 0 ? { tags: serializeContactTags(row.tags) } : {}),
            leadStatus: row.leadStatus,
            status: row.status,
            ...(Object.keys(row.customFields).length > 0
              ? { customFields: serializeCustomFieldsJson(row.customFields) }
              : {}),
            updatedAt: new Date(),
          },
          select: { id: true },
        });
        updatedCount += 1;
        continue;
      }

      const created = await prisma.contact.create({
        data: {
          organizationId: orgId,
          environment,
          name: row.name,
          phoneNumber: row.phoneDigits,
          waId: row.phoneDigits,
          email: row.email,
          company: row.company,
          source: row.source || "csv_import",
          tags: serializeContactTags(row.tags) || "CSV Import",
          leadStatus: row.leadStatus,
          status: row.status,
          customFields: serializeCustomFieldsJson(row.customFields),
        },
        select: { id: true },
      });
      createdCount += 1;

      await dispatchAutomationEvent({
        organizationId: orgId,
        environment,
        triggerType: "new_contact",
        eventId: `csv:${created.id}`,
        contactId: created.id,
        loopDepth: 1,
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      summary: {
        totalRows: parsed.totalDataRows,
        createdCount,
        updatedCount,
        skippedDuplicateCount,
        crossTenantConflictCount,
        invalidRowCount: rowErrors.length,
      },
      errors: rowErrors.slice(0, 50),
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
