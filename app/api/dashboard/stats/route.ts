import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getWhatsAppConnection, validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { getOrganizationBillingSummary } from "@/lib/plans";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const msgOrgFilter = { organizationId: orgId, environment };
    const contactOrgFilter = { organizationId: orgId, environment };

    // Performance optimization: consolidate 13 sequential/scattered queries into one parallel batch
    // using grouped aggregations + billing/trial summary in the same request.
    const [
      prodConfig,
      sandConfig,
      messageGroups,
      todayOutboundGroups,
      contactGroups,
      openConversations,
      recentContacts,
      billingSummary,
    ] = await Promise.all([
      getWhatsAppConnection(orgId, "production"),
      getWhatsAppConnection(orgId, "sandbox"),
      prisma.message
        .groupBy({
          by: ["direction", "status"],
          where: msgOrgFilter,
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.message
        .groupBy({
          by: ["status"],
          where: {
            ...msgOrgFilter,
            direction: "outbound",
            timestamp: { gte: todayStart },
          },
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.contact
        .groupBy({
          by: ["status"],
          where: contactOrgFilter,
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.contact
        .count({
          where: {
            ...contactOrgFilter,
            messages: {
              some: { environment },
            },
          },
        })
        .catch(() => 0),
      prisma.contact
        .findMany({
          where: contactOrgFilter,
          include: {
            messages: {
              where: { environment },
              orderBy: { timestamp: "desc" },
              take: 1,
            },
          },
          orderBy: { updatedAt: "desc" },
          take: 5,
        })
        .catch(() => []),
      orgId ? getOrganizationBillingSummary(orgId).catch(() => null) : Promise.resolve(null),
    ]);

    const activeConfig = environment === "sandbox" ? sandConfig : prodConfig;

    let totalMessages = 0;
    let totalOutbound = 0;
    let totalInbound = 0;
    let deliveredOutbound = 0;
    let readMessages = 0;

    for (const row of messageGroups) {
      const cnt = row._count?._all ?? 0;
      totalMessages += cnt;
      if (row.direction === "outbound") {
        totalOutbound += cnt;
        if (row.status === "delivered" || row.status === "read") {
          deliveredOutbound += cnt;
        }
      } else if (row.direction === "inbound") {
        totalInbound += cnt;
      }
      if (row.status === "read") {
        readMessages += cnt;
      }
    }

    let messagesSentToday = 0;
    let messagesDeliveredToday = 0;
    for (const row of todayOutboundGroups) {
      if (row.status === "failed") continue;
      const cnt = row._count?._all ?? 0;
      messagesSentToday += cnt;
      if (row.status === "delivered" || row.status === "read") {
        messagesDeliveredToday += cnt;
      }
    }

    let totalContacts = 0;
    let activeContacts = 0;
    for (const row of contactGroups) {
      const cnt = row._count?._all ?? 0;
      totalContacts += cnt;
      if (row.status === "active") {
        activeContacts += cnt;
      }
    }

    const deliveryRate =
      totalOutbound > 0 ? Math.round((deliveredOutbound / totalOutbound) * 100) : 0;
    const readRate = totalMessages > 0 ? Math.round((readMessages / totalMessages) * 100) : 0;

    const recentInquiries = recentContacts.map((c) => {
      const latestMsg = c.messages[0];
      let formattedTime = "Recent";
      if (latestMsg?.timestamp) {
        const d = new Date(latestMsg.timestamp);
        const now = new Date();
        if (d.toDateString() === now.toDateString()) {
          formattedTime = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        } else {
          formattedTime = d.toLocaleDateString([], { month: "short", day: "numeric" });
        }
      }

      return {
        id: c.id,
        name: c.name || `+${c.phoneNumber}`,
        phone: c.phoneNumber.startsWith("+") ? c.phoneNumber : `+${c.phoneNumber}`,
        lastMessage: latestMsg?.content || "Conversation opened",
        direction: latestMsg?.direction || "inbound",
        status: latestMsg?.status || "delivered",
        time: formattedTime,
        unread: latestMsg?.direction === "inbound" && latestMsg?.status !== "read",
        environment: c.environment,
      };
    });

    const now = new Date();
    const todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);

    const [
      leadStatusGroups,
      followUpsDueToday,
      overdueFollowUps,
      upcomingAppointments,
      followUpMessagesSent,
      upcomingAgenda,
    ] = await Promise.all([
      prisma.contact
        .groupBy({
          by: ["leadStatus"],
          where: contactOrgFilter,
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.reminder
        .count({
          where: {
            organizationId: orgId,
            environment,
            status: { in: ["pending", "due", "snoozed"] },
            dueAt: { gte: now, lte: todayEnd },
          },
        })
        .catch(() => 0),
      prisma.reminder
        .count({
          where: {
            organizationId: orgId,
            environment,
            status: { in: ["pending", "due", "snoozed"] },
            dueAt: { lt: now },
          },
        })
        .catch(() => 0),
      prisma.reminder
        .count({
          where: {
            organizationId: orgId,
            environment,
            reminderType: "appointment_reminder",
            status: { in: ["pending", "due", "snoozed"] },
            dueAt: { gte: now },
          },
        })
        .catch(() => 0),
      prisma.scheduledMessage
        .count({
          where: {
            organizationId: orgId,
            environment,
            status: { in: ["sent", "delivered", "read"] },
          },
        })
        .catch(() => 0),
      prisma.reminder
        .findMany({
          where: {
            organizationId: orgId,
            environment,
            status: { in: ["pending", "due", "snoozed"] },
          },
          select: {
            id: true,
            title: true,
            dueAt: true,
            scheduledDate: true,
            scheduledTime: true,
            timezone: true,
            reminderType: true,
            status: true,
            contact: { select: { id: true, name: true, phoneNumber: true } },
          },
          orderBy: { dueAt: "asc" },
          take: 5,
        })
        .catch(() => []),
    ]);

    let newLeads = 0;
    let interestedLeads = 0;
    let convertedCustomers = 0;
    for (const row of leadStatusGroups) {
      const cnt = row._count?._all ?? 0;
      if (row.leadStatus === "new") newLeads += cnt;
      if (row.leadStatus === "interested") interestedLeads += cnt;
      if (row.leadStatus === "converted") convertedCustomers += cnt;
    }

    return NextResponse.json({
      success: true,
      environment,
      stats: {
        totalMessages,
        totalOutbound,
        totalInbound,
        deliveredOutbound,
        readMessages,
        totalContacts,
        activeContacts,
        messagesSentToday,
        messagesDeliveredToday,
        openConversations,
        deliveryRate,
        readRate,
      },
      crm: {
        totalContacts,
        newLeads,
        interestedLeads,
        convertedCustomers,
        followUpsDueToday,
        overdueFollowUps,
        upcomingAppointments,
        followUpMessagesSent,
        upcomingAgenda,
      },
      recentInquiries,
      subscription: billingSummary
        ? {
            planSlug: billingSummary.plan.slug,
            planName: billingSummary.plan.name,
            currency: billingSummary.billing.currency,
            monthlyLimit: billingSummary.limits.monthlyMessages,
            usedThisMonth: billingSummary.usage.outboundMessagesThisMonth,
            remainingMessages: billingSummary.usage.remainingMessages,
            percentageUsed: billingSummary.usage.percentageUsed,
            resetDate: billingSummary.usage.resetDate,
            subscriptionStatus: billingSummary.billing.subscriptionStatus,
            paymentStatus: billingSummary.billing.paymentStatus,
            trial: billingSummary.trial,
          }
        : null,
      metaConfig: {
        isConfigured: activeConfig.isConfigured,
        phoneNumberId: activeConfig.phoneNumberId || "Not configured",
        wabaId: activeConfig.wabaId || "Not configured",
        displayPhoneNumber: activeConfig.displayPhoneNumber,
        verifiedName: activeConfig.verifiedName,
        status: activeConfig.status,
        hasAccessToken: Boolean(activeConfig.accessToken),
        verifyToken: activeConfig.webhookVerifyToken,
        environment,
      },
      connections: {
        production: {
          configured: prodConfig.isConfigured,
          status: prodConfig.status,
          displayPhoneNumber: prodConfig.displayPhoneNumber,
          phoneNumberId: prodConfig.phoneNumberId,
        },
        sandbox: {
          configured: sandConfig.isConfigured,
          status: sandConfig.status,
          displayPhoneNumber: sandConfig.displayPhoneNumber,
          phoneNumberId: sandConfig.phoneNumberId,
        },
      },
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
