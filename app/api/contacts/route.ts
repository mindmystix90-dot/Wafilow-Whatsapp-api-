import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { normalizePhoneNumber, validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import {
  parseContactTags,
  parseCustomFieldsJson,
  serializeContactTags,
  serializeCustomFieldsJson,
  VALID_CONTACT_STATUSES,
  VALID_LEAD_STATUSES,
} from "@/lib/crm";
import { isMissingColumnError, isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await requireActiveUserSession();
    const orgId = user.organizationId;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    const search = (searchParams.get("search") || "").trim().toLowerCase();
    const leadStatusFilter = (searchParams.get("leadStatus") || "all").trim().toLowerCase();
    const statusFilter = (searchParams.get("status") || "all").trim().toLowerCase();
    const tagFilter = (searchParams.get("tag") || "").trim().toLowerCase();
    const assignedFilter = (searchParams.get("assignedUserId") || "all").trim();

    let crmSchemaReady = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let contacts: Array<any> = [];

    try {
      contacts = await prisma.contact.findMany({
        where: {
          organizationId: orgId,
          environment,
        },
        select: {
          id: true,
          name: true,
          phoneNumber: true,
          email: true,
          company: true,
          photoUrl: true,
          source: true,
          assignedUserId: true,
          assignedUser: { select: { id: true, name: true, email: true } },
          tags: true,
          status: true,
          leadStatus: true,
          nextFollowUpAt: true,
          lastInteractionAt: true,
          customFields: true,
          environment: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              reminders: { where: { status: { in: ["pending", "due", "snoozed"] } } },
            },
          },
        },
        orderBy: { updatedAt: "desc" },
      });
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
      crmSchemaReady = false;
      contacts = await prisma.contact.findMany({
        where: {
          organizationId: orgId,
          environment,
        },
        select: {
          id: true,
          name: true,
          phoneNumber: true,
          tags: true,
          status: true,
          environment: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
      });
    }

    const formatted = contacts
      .map((c) => {
        const tags = parseContactTags(c.tags);
        return {
          id: c.id,
          name: c.name,
          phone: c.phoneNumber.startsWith("+") ? c.phoneNumber : `+${c.phoneNumber}`,
          rawPhone: c.phoneNumber,
          email: c.email ?? null,
          company: c.company ?? null,
          photoUrl: c.photoUrl ?? null,
          source: c.source ?? "manual",
          assignedUserId: c.assignedUserId ?? null,
          assignedUser: c.assignedUser ?? null,
          tags: tags.length > 0 ? tags : ["WhatsApp"],
          status: c.status || "active",
          leadStatus: c.leadStatus || "new",
          nextFollowUpAt: c.nextFollowUpAt ?? null,
          lastInteractionAt: c.lastInteractionAt ?? null,
          customFields: parseCustomFieldsJson(c.customFields),
          optIn: (c.status || "active") === "active",
          environment: c.environment,
          upcomingReminderCount: c._count?.reminders ?? 0,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        };
      })
      .filter((c) => {
        if (leadStatusFilter && leadStatusFilter !== "all" && c.leadStatus !== leadStatusFilter) {
          return false;
        }
        if (statusFilter && statusFilter !== "all" && c.status !== statusFilter) {
          return false;
        }
        if (tagFilter && !c.tags.some((t) => t.toLowerCase() === tagFilter)) {
          return false;
        }
        if (assignedFilter === "unassigned" && c.assignedUserId) {
          return false;
        } else if (
          assignedFilter &&
          assignedFilter !== "all" &&
          assignedFilter !== "unassigned" &&
          c.assignedUserId !== assignedFilter
        ) {
          return false;
        }
        if (search) {
          const hay = `${c.name} ${c.phone} ${c.email || ""} ${c.company || ""} ${c.tags.join(" ")}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

    return NextResponse.json({
      success: true,
      environment,
      crmSchemaReady,
      contacts: formatted,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireActiveUserSession();
    const orgId = user.organizationId;

    const body = await req.json().catch(() => ({}));
    const {
      name,
      phone,
      email,
      company,
      photoUrl,
      source,
      assignedUserId,
      leadStatus,
      status,
      tags,
      customFields,
      nextFollowUpAt,
      environment: rawEnv = "production",
      rejectDuplicate = false,
    } = body;

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    if (!phone) {
      return NextResponse.json({ success: false, error: "Phone number is required" }, { status: 400 });
    }

    const norm = normalizePhoneNumber(phone);
    if (!norm.valid) {
      return NextResponse.json({ success: false, error: norm.error }, { status: 400 });
    }

    const cleanEmail =
      typeof email === "string" && email.trim()
        ? email.trim().toLowerCase().slice(0, 160)
        : undefined;
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json({ success: false, error: "Invalid contact email format." }, { status: 400 });
    }

    const cleanLeadStatus =
      typeof leadStatus === "string" && VALID_LEAD_STATUSES.has(leadStatus.trim().toLowerCase())
        ? leadStatus.trim().toLowerCase()
        : "new";
    const cleanStatus =
      typeof status === "string" && VALID_CONTACT_STATUSES.has(status.trim().toLowerCase())
        ? status.trim().toLowerCase()
        : "active";

    let verifiedAssignee: string | null | undefined = undefined;
    if (assignedUserId === null || assignedUserId === "") {
      verifiedAssignee = null;
    } else if (typeof assignedUserId === "string" && assignedUserId.trim()) {
      const member = await prisma.user.findFirst({
        where: { id: assignedUserId.trim(), organizationId: orgId },
        select: { id: true },
      });
      if (!member) {
        return NextResponse.json(
          { success: false, error: "Selected team member does not belong to your workspace." },
          { status: 400 }
        );
      }
      verifiedAssignee = member.id;
    }

    const existing = await prisma.contact.findUnique({
      where: { phoneNumber: norm.digits },
      select: { id: true, organizationId: true, environment: true },
    });

    if (existing && existing.organizationId && existing.organizationId !== orgId) {
      return NextResponse.json(
        { success: false, error: "This phone number is already registered to another workspace." },
        { status: 409 }
      );
    }

    if (existing && rejectDuplicate) {
      return NextResponse.json(
        { success: false, error: "A contact with this phone number already exists in your workspace." },
        { status: 409 }
      );
    }

    const serializedTags = Array.isArray(tags)
      ? serializeContactTags(tags.map(String))
      : typeof tags === "string" && tags.trim()
      ? serializeContactTags(tags.split(","))
      : undefined;

    const parsedNextFollowUp =
      nextFollowUpAt && !Number.isNaN(new Date(nextFollowUpAt).getTime())
        ? new Date(nextFollowUpAt)
        : undefined;

    const nextContactEnv = existing?.environment === "production" ? "production" : environment;
    const defaultTag = environment === "sandbox" ? "Sandbox Contact" : "Direct Contact";

    const baselineSelect = {
      id: true,
      name: true,
      phoneNumber: true,
      waId: true,
      tags: true,
      status: true,
      environment: true,
      organizationId: true,
      createdAt: true,
      updatedAt: true,
    };

    let contact;
    try {
      contact = await prisma.contact.upsert({
        where: { phoneNumber: norm.digits },
        update: {
          name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : undefined,
          ...(cleanEmail !== undefined ? { email: cleanEmail } : {}),
          ...(typeof company === "string" ? { company: company.trim().slice(0, 120) || null } : {}),
          ...(typeof photoUrl === "string" ? { photoUrl: photoUrl.trim().slice(0, 500) || null } : {}),
          ...(typeof source === "string" && source.trim() ? { source: source.trim().slice(0, 64) } : {}),
          ...(verifiedAssignee !== undefined ? { assignedUserId: verifiedAssignee } : {}),
          ...(serializedTags !== undefined ? { tags: serializedTags } : {}),
          ...(leadStatus ? { leadStatus: cleanLeadStatus } : {}),
          ...(parsedNextFollowUp ? { nextFollowUpAt: parsedNextFollowUp } : {}),
          ...(customFields && typeof customFields === "object"
            ? { customFields: serializeCustomFieldsJson(customFields as Record<string, unknown>) }
            : {}),
          organizationId: orgId,
          environment: nextContactEnv,
          status: status ? cleanStatus : "active",
          updatedAt: new Date(),
        },
        create: {
          name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : norm.formatted,
          phoneNumber: norm.digits,
          waId: norm.digits,
          email: cleanEmail || null,
          company: typeof company === "string" ? company.trim().slice(0, 120) || null : null,
          photoUrl: typeof photoUrl === "string" ? photoUrl.trim().slice(0, 500) || null : null,
          source: typeof source === "string" && source.trim() ? source.trim().slice(0, 64) : "manual",
          assignedUserId: verifiedAssignee ?? null,
          tags: serializedTags || defaultTag,
          status: cleanStatus,
          leadStatus: cleanLeadStatus,
          nextFollowUpAt: parsedNextFollowUp ?? null,
          customFields:
            customFields && typeof customFields === "object"
              ? serializeCustomFieldsJson(customFields as Record<string, unknown>)
              : "{}",
          organizationId: orgId,
          environment,
        },
        select: {
          ...baselineSelect,
          email: true,
          company: true,
          photoUrl: true,
          source: true,
          assignedUserId: true,
          leadStatus: true,
          nextFollowUpAt: true,
          lastInteractionAt: true,
          customFields: true,
        },
      });
    } catch (colErr) {
      if (!isMissingColumnError(colErr)) throw colErr;
      contact = await prisma.contact.upsert({
        where: { phoneNumber: norm.digits },
        update: {
          name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : undefined,
          tags: serializedTags !== undefined ? serializedTags : undefined,
          organizationId: orgId,
          environment: nextContactEnv,
          status: status ? cleanStatus : "active",
          updatedAt: new Date(),
        },
        create: {
          name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : norm.formatted,
          phoneNumber: norm.digits,
          waId: norm.digits,
          tags: serializedTags || defaultTag,
          status: cleanStatus,
          organizationId: orgId,
          environment,
        },
        select: baselineSelect,
      });
    }

    if (!existing) {
      await dispatchAutomationEvent({
        organizationId: orgId,
        environment,
        triggerType: "new_contact",
        eventId: `contact:${contact.id}`,
        contactId: contact.id,
      }).catch((autoErr) => {
        console.error("[Contacts API] new_contact automation error:", autoErr);
      });
    }

    return NextResponse.json({ success: true, environment, contact });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
