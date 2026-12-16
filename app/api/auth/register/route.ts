import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { evaluateReleaseGate } from "@/lib/release-gate";
import { startOrganizationTrialTx } from "@/lib/trial";
import { normalizePhoneToE164 } from "@/lib/phone";
import { isMissingColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    // Enforce platform maintenance mode / registration pause before creating new accounts
    const gateCheck = await evaluateReleaseGate({ scope: "registration" });
    if (!gateCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error:
            gateCheck.reason ||
            "Account registration is temporarily paused during scheduled maintenance.",
        },
        { status: gateCheck.statusCode }
      );
    }

    const body = await req.json().catch(() => ({}));
    const {
      name,
      email,
      password,
      confirmPassword,
      organizationName,
      phoneCountryCode,
      phoneNumber,
      phone,
      role,
    } = body;

    // Security Hardening: Never allow public registration to inject administrative roles
    if (role && (role === "super_admin" || role === "admin")) {
      return NextResponse.json(
        { success: false, error: "Privileged administrator registration is not permitted via public registration." },
        { status: 403 }
      );
    }

    if (!name || typeof name !== "string" || !name.trim()) {
      return NextResponse.json(
        { success: false, error: "Full name is required." },
        { status: 400 }
      );
    }

    if (!email || typeof email !== "string" || !email.includes("@")) {
      return NextResponse.json(
        { success: false, error: "A valid email address is required." },
        { status: 400 }
      );
    }

    const rawPhone = typeof phoneNumber === "string" ? phoneNumber : typeof phone === "string" ? phone : "";
    const phoneNorm = normalizePhoneToE164(
      rawPhone,
      typeof phoneCountryCode === "string" ? phoneCountryCode : undefined
    );
    if (!phoneNorm.valid) {
      return NextResponse.json(
        { success: false, error: phoneNorm.error || "A valid international phone number is required." },
        { status: 400 }
      );
    }

    if (!password || typeof password !== "string" || password.length < 6) {
      return NextResponse.json(
        { success: false, error: "Password must be at least 6 characters long." },
        { status: 400 }
      );
    }

    if (confirmPassword !== undefined && password !== confirmPassword) {
      return NextResponse.json(
        { success: false, error: "Password and confirmation password do not match." },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if user already exists by email (explicit select protects against pre-migration columns)
    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      return NextResponse.json(
        { success: false, error: "An account with this email already exists." },
        { status: 409 }
      );
    }

    // Prevent accidental duplicate registrations by personal phone number
    try {
      const existingPhoneUser = await prisma.user.findFirst({
        where: { phoneNumber: phoneNorm.e164 },
        select: { id: true },
      });
      if (existingPhoneUser) {
        return NextResponse.json(
          { success: false, error: "An account with this phone number is already registered." },
          { status: 409 }
        );
      }
    } catch (phoneLookupErr) {
      if (!isMissingColumnError(phoneLookupErr)) {
        throw phoneLookupErr;
      }
    }

    // Hash password securely with bcrypt
    const hashedPassword = await bcrypt.hash(password, 10);

    // Atomically setup Organization, automatic 7-day / 1,000-message Free Trial, and User inside a transaction.
    // Never creates a WhatsAppConnection from the signup personal phone number.
    const { user: newUser, trial } = await prisma.$transaction(async (tx) => {
      const duplicateInTx = await tx.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      });

      if (duplicateInTx) {
        throw new Error("EMAIL_EXISTS");
      }

      try {
        const dupPhoneInTx = await tx.user.findFirst({
          where: { phoneNumber: phoneNorm.e164 },
          select: { id: true },
        });
        if (dupPhoneInTx) {
          throw new Error("PHONE_EXISTS");
        }
      } catch (txPhoneErr) {
        if (txPhoneErr instanceof Error && txPhoneErr.message === "PHONE_EXISTS") {
          throw txPhoneErr;
        }
        if (!isMissingColumnError(txPhoneErr)) {
          throw txPhoneErr;
        }
      }

      // Guaranteed Multi-Tenant Isolation: dedicated Organization with unconfigured WhatsApp fields
      const cleanOrgName =
        (typeof organizationName === "string" && organizationName.trim()) ||
        `${name.trim()}'s Workspace`;

      let newOrg: { id: string };
      try {
        newOrg = await tx.organization.create({
          data: {
            name: cleanOrgName.slice(0, 120),
            planTier: "trial",
            monthlyLimit: 1000,
            status: "active",
            webhookVerifyToken: `wafilow_${Math.random().toString(36).substring(2, 12)}_${Date.now().toString(36)}`,
            accessToken: null,
            phoneNumberId: null,
            wabaId: null,
            displayPhoneNumber: null,
          },
          select: { id: true },
        });
      } catch (orgCreateErr) {
        if (isMissingColumnError(orgCreateErr)) {
          newOrg = await tx.organization.create({
            data: {
              name: cleanOrgName.slice(0, 120),
              webhookVerifyToken: `wafilow_${Math.random().toString(36).substring(2, 12)}_${Date.now().toString(36)}`,
              accessToken: null,
              phoneNumberId: null,
              wabaId: null,
              displayPhoneNumber: null,
            },
            select: { id: true },
          });
        } else {
          throw orgCreateErr;
        }
      }
      const targetOrgId = newOrg.id;

      let createdUser: {
        id: string;
        name: string | null;
        email: string | null;
        role: string;
        organizationId: string | null;
        phoneCountryCode?: string | null;
        phoneNumber?: string | null;
        createdAt: Date;
      };

      try {
        createdUser = await tx.user.create({
          data: {
            name: name.trim().slice(0, 100),
            email: normalizedEmail,
            password: hashedPassword,
            role: "customer",
            organizationId: targetOrgId,
            phoneCountryCode: phoneNorm.countryCode,
            phoneNumber: phoneNorm.e164,
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            organizationId: true,
            phoneCountryCode: true,
            phoneNumber: true,
            createdAt: true,
          },
        });
      } catch (userColErr) {
        if (!isMissingColumnError(userColErr)) throw userColErr;
        createdUser = await tx.user.create({
          data: {
            name: name.trim().slice(0, 100),
            email: normalizedEmail,
            password: hashedPassword,
            role: "customer",
            organizationId: targetOrgId,
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            organizationId: true,
            createdAt: true,
          },
        });
      }

      const trialActivation = await startOrganizationTrialTx(tx, targetOrgId, {
        planSlug: "trial",
        actorId: createdUser.id,
        actorEmail: createdUser.email,
      });

      return {
        user: createdUser,
        trial: {
          started: trialActivation.started,
          planSlug: "trial",
          messageLimit: 1000,
          startedAt: trialActivation.trialStartedAt.toISOString(),
          endsAt: trialActivation.trialEndsAt.toISOString(),
          daysRemaining: trialActivation.daysRemaining,
        },
      };
    });

    return NextResponse.json({
      success: true,
      message: "Account created successfully. Your 7-day free trial with 1,000 outbound WhatsApp messages is now active.",
      user: newUser,
      trial,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message === "EMAIL_EXISTS") {
      return NextResponse.json(
        { success: false, error: "An account with this email already exists." },
        { status: 409 }
      );
    }
    if (error instanceof Error && error.message === "PHONE_EXISTS") {
      return NextResponse.json(
        { success: false, error: "An account with this phone number is already registered." },
        { status: 409 }
      );
    }

    console.error("[Register Error]:", error);
    return NextResponse.json(
      { success: false, error: "Unable to create account. Please try again." },
      { status: 500 }
    );
  }
}
