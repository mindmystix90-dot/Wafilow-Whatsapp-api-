import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { searchParams } = new URL(req.url);
    const limit = Math.min(50, Math.max(5, Number(searchParams.get("limit") || 20)));

    try {
      const whereClause = {
        organizationId: orgId,
        OR: [{ userId: sessionUser.userId }, { userId: null }],
      };

      const [notifications, unreadCount] = await Promise.all([
        prisma.notification.findMany({
          where: whereClause,
          orderBy: { createdAt: "desc" },
          take: limit,
        }),
        prisma.notification.count({
          where: { ...whereClause, isRead: false },
        }),
      ]);

      return NextResponse.json({
        success: true,
        unreadCount,
        notifications,
      });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({
          success: true,
          unreadCount: 0,
          notifications: [],
          schemaReady: false,
        });
      }
      throw err;
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const body = await req.json().catch(() => ({}));

    const now = new Date();
    if (body.markAll === true) {
      await prisma.notification
        .updateMany({
          where: {
            organizationId: orgId,
            OR: [{ userId: sessionUser.userId }, { userId: null }],
            isRead: false,
          },
          data: { isRead: true, readAt: now },
        })
        .catch(() => {});
      return NextResponse.json({ success: true });
    }

    const notificationId =
      typeof body.notificationId === "string" ? body.notificationId.trim() : "";
    if (!notificationId) {
      return NextResponse.json(
        { success: false, error: "Provide notificationId or markAll: true." },
        { status: 400 }
      );
    }

    await prisma.notification
      .updateMany({
        where: {
          id: notificationId,
          organizationId: orgId,
          OR: [{ userId: sessionUser.userId }, { userId: null }],
        },
        data: { isRead: true, readAt: now },
      })
      .catch(() => {});

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
