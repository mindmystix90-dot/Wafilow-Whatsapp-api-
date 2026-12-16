import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { getWhatsAppConnection, validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { getServerWhatsAppEnv } from "@/lib/env";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    const statusFilter = (searchParams.get("status") || "ALL").trim().toUpperCase();
    const syncMeta = searchParams.get("sync") === "1";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    // Optional live sync from Meta WABA templates endpoint if requested and connected
    if (syncMeta) {
      const conn = await getWhatsAppConnection(orgId, environment);
      if (conn.isConfigured && conn.wabaId && conn.accessToken) {
        try {
          const apiVersion = getServerWhatsAppEnv().apiVersion;
          const res = await fetch(
            `https://graph.facebook.com/${apiVersion}/${conn.wabaId}/message_templates?fields=name,status,category,language,components&limit=50`,
            { headers: { Authorization: `Bearer ${conn.accessToken}` } }
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok && Array.isArray(data.data)) {
            for (const item of data.data) {
              const name = String(item.name || "").trim();
              if (!name) continue;
              const bodyComp = Array.isArray(item.components)
                ? item.components.find((c: { type?: string }) => c.type === "BODY")
                : null;
              const bodyText = String(bodyComp?.text || `Template: ${name}`);
              const status = String(item.status || "PENDING").toUpperCase();
              const language = String(item.language || "en_US");
              const category = String(item.category || "UTILITY").toUpperCase();

              const existing = await prisma.template
                .findFirst({ where: { organizationId: orgId, name } })
                .catch(() => null);
              if (existing) {
                await prisma.template
                  .update({
                    where: { id: existing.id },
                    data: { status, category, language, body: bodyText, environment },
                  })
                  .catch(() => {});
              } else {
                await prisma.template
                  .create({
                    data: {
                      organizationId: orgId,
                      environment,
                      name,
                      category,
                      language,
                      status,
                      body: bodyText,
                    },
                  })
                  .catch(() => {});
              }
            }
          }
        } catch {
          // Non-fatal Meta sync warning
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let templates: Array<any> = [];
    try {
      templates = await prisma.template.findMany({
        where: {
          organizationId: orgId,
          ...(statusFilter !== "ALL" ? { status: statusFilter } : {}),
        },
        orderBy: { createdAt: "desc" },
      });

      // Ensure baseline Meta `hello_world` template is seeded for the workspace if none exist yet
      if (templates.length === 0 && statusFilter === "ALL") {
        const baseline = await prisma.template
          .create({
            data: {
              organizationId: orgId,
              environment,
              name: "hello_world",
              category: "UTILITY",
              language: "en_US",
              status: "APPROVED",
              body: "Hello World! Welcome and congratulations! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta.",
            },
          })
          .catch(() => null);
        if (baseline) templates = [baseline];
      }
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        templates = [
          {
            id: "hello-world-default",
            name: "hello_world",
            category: "UTILITY",
            language: "en_US",
            status: "APPROVED",
            body: "Hello World! Welcome and congratulations! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta.",
            createdAt: new Date().toISOString(),
          },
        ];
      } else {
        throw err;
      }
    }

    return NextResponse.json({ success: true, templates });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const rawName = typeof body.name === "string" ? body.name.trim() : "";
    const normalizedName = rawName.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    const rawCategory = typeof body.category === "string" ? body.category.trim().toUpperCase() : "UTILITY";
    const category = ["UTILITY", "MARKETING", "AUTHENTICATION"].includes(rawCategory)
      ? rawCategory
      : "UTILITY";
    const language = typeof body.language === "string" && body.language.trim() ? body.language.trim() : "en_US";
    const rawStatus = typeof body.status === "string" ? body.status.trim().toUpperCase() : "PENDING";
    const status = ["APPROVED", "PENDING", "REJECTED"].includes(rawStatus) ? rawStatus : "PENDING";
    const bodyText = typeof body.body === "string" ? body.body.trim().slice(0, 2048) : "";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(body.environment || "production");
    } catch {
      environment = "production";
    }

    if (!normalizedName) {
      return NextResponse.json({ success: false, error: "Template name is required." }, { status: 400 });
    }
    if (!bodyText) {
      return NextResponse.json({ success: false, error: "Template body text is required." }, { status: 400 });
    }

    const template = await prisma.template.create({
      data: {
        organizationId: orgId,
        environment,
        name: normalizedName,
        category,
        language,
        status,
        body: bodyText,
      },
    });

    return NextResponse.json({ success: true, template });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
