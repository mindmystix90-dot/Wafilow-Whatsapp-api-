import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { normalizePhoneToE164 } from "@/lib/phone";
import { isMissingColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/user/profile
 * Returns the authenticated Wafilow user's personal profile.
 * Strictly user-isolated: users only access their own profile.
 */
export async function GET() {
  try {
    const sessionUser = await requireActiveUserSession();
    const userId = sessionUser.userId;

    let user: {
      id: string;
      name: string | null;
      email: string | null;
      image: string | null;
      role: string;
      phoneCountryCode?: string | null;
      phoneNumber?: string | null;
      organizationId: string | null;
      createdAt: Date;
      organization: { id: string; name: string } | null;
    } | null = null;

    try {
      user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          role: true,
          phoneCountryCode: true,
          phoneNumber: true,
          organizationId: true,
          createdAt: true,
          organization: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
    } catch (colErr) {
      if (!isMissingColumnError(colErr)) throw colErr;
      user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          role: true,
          organizationId: true,
          createdAt: true,
          organization: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
    }

    if (!user) {
      return NextResponse.json(
        { success: false, error: "User profile not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        name: user.name || "",
        email: user.email || "",
        image: user.image || null,
        role: user.role || "user",
        phoneCountryCode: user.phoneCountryCode || null,
        phoneNumber: user.phoneNumber || null,
        organizationId: user.organizationId || null,
        organizationName: user.organization?.name || "Default Workspace",
        createdAt: user.createdAt,
      },
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

/**
 * PATCH /api/user/profile
 * Updates the user's personal display name and optional personal phone number (E.164).
 * Disallows client-supplied modification of role, organizationId, email, or WhatsApp credentials.
 */
export async function PATCH(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const userId = sessionUser.userId;

    const body = await req.json().catch(() => ({}));
    const { name, phoneCountryCode, phoneNumber } = body;

    if (name !== undefined && (typeof name !== "string" || name.trim().length === 0)) {
      return NextResponse.json(
        { success: false, error: "Display name cannot be empty." },
        { status: 400 }
      );
    }

    const cleanName = typeof name === "string" ? name.trim().slice(0, 100) : undefined;
    let normalizedPhoneUpdate:
      | { phoneCountryCode: string; phoneNumber: string }
      | { phoneCountryCode: null; phoneNumber: null }
      | undefined;

    if (phoneNumber !== undefined) {
      if (phoneNumber === null || String(phoneNumber).trim() === "") {
        normalizedPhoneUpdate = { phoneCountryCode: null, phoneNumber: null };
      } else {
        const phoneNorm = normalizePhoneToE164(
          String(phoneNumber),
          typeof phoneCountryCode === "string" ? phoneCountryCode : undefined
        );
        if (!phoneNorm.valid) {
          return NextResponse.json(
            { success: false, error: phoneNorm.error || "Invalid international phone number." },
            { status: 400 }
          );
        }
        try {
          const dup = await prisma.user.findFirst({
            where: {
              phoneNumber: phoneNorm.e164,
              NOT: { id: userId },
            },
            select: { id: true },
          });
          if (dup) {
            return NextResponse.json(
              { success: false, error: "This phone number is already associated with another account." },
              { status: 409 }
            );
          }
        } catch (lookupErr) {
          if (!isMissingColumnError(lookupErr)) throw lookupErr;
        }
        normalizedPhoneUpdate = {
          phoneCountryCode: phoneNorm.countryCode,
          phoneNumber: phoneNorm.e164,
        };
      }
    }

    let updatedUser: {
      id: string;
      name: string | null;
      email: string | null;
      image: string | null;
      role: string;
      phoneCountryCode?: string | null;
      phoneNumber?: string | null;
    };

    try {
      updatedUser = await prisma.user.update({
        where: { id: userId },
        data: {
          ...(cleanName !== undefined ? { name: cleanName } : {}),
          ...(normalizedPhoneUpdate || {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          role: true,
          phoneCountryCode: true,
          phoneNumber: true,
        },
      });
    } catch (colErr) {
      if (!isMissingColumnError(colErr)) throw colErr;
      updatedUser = await prisma.user.update({
        where: { id: userId },
        data: {
          ...(cleanName !== undefined ? { name: cleanName } : {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          role: true,
        },
      });
    }

    return NextResponse.json({
      success: true,
      message: "Profile updated successfully.",
      user: updatedUser,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
