import crypto from "crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

async function recordAuditLog(params: {
  actorId: string;
  actorEmail?: string;
  action: string;
  targetType: string;
  targetId: string;
  organizationId?: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: params.actorId,
        actorEmail: params.actorEmail || params.actorId,
        action: params.action,
        targetType: params.targetType.toUpperCase(),
        targetId: params.targetId,
        details: JSON.stringify({
          ...(params.organizationId ? { organizationId: params.organizationId } : {}),
          ...(params.metadata || {}),
        }),
      },
    });
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[Team AuditLog] Failed to record audit entry:", err);
    }
  }
}

export type WorkspaceRole = "owner" | "admin" | "agent";

export const SEAT_LIMITS_BY_PLAN: Record<string, number> = {
  trial: 3,
  free: 2,
  starter: 3,
  growth: 10,
  pro: 25,
  enterprise: 100,
};

export const INVITE_EXPIRY_DAYS = 7;

export function normalizeWorkspaceRole(rawRole: string | null | undefined): WorkspaceRole | "super_admin" {
  const r = (rawRole || "").trim().toLowerCase();
  if (r === "super_admin") return "super_admin";
  if (r === "owner" || r === "customer") return "owner";
  if (r === "admin") return "admin";
  return "agent";
}

export function canManageWorkspaceTeam(rawRole: string | null | undefined): boolean {
  const normalized = normalizeWorkspaceRole(rawRole);
  return normalized === "super_admin" || normalized === "owner" || normalized === "admin";
}

export function isValidInviteRole(role: string): role is "admin" | "agent" {
  return role === "admin" || role === "agent";
}

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken.trim()).digest("hex");
}

export function generateInviteToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString("hex");
  return { rawToken, tokenHash: hashInviteToken(rawToken) };
}

export function isEmailDeliveryConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

export function getSeatLimitForPlan(planTier: string | null | undefined): number {
  const key = (planTier || "trial").trim().toLowerCase();
  return SEAT_LIMITS_BY_PLAN[key] ?? SEAT_LIMITS_BY_PLAN.trial;
}

export interface WorkspaceTeamMemberDTO {
  id: string;
  name: string | null;
  email: string;
  role: string;
  workspaceRole: WorkspaceRole | "super_admin";
  status: string;
  createdAt: string;
  assignedConversations: number;
}

export interface WorkspaceTeamInviteDTO {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  invitedByEmail: string | null;
}

export interface WorkspaceTeamSummary {
  organizationId: string;
  organizationName: string;
  planTier: string;
  seatLimit: number;
  usedSeats: number;
  pendingSeats: number;
  canInviteMore: boolean;
  emailDeliveryConfigured: boolean;
  members: WorkspaceTeamMemberDTO[];
  invites: WorkspaceTeamInviteDTO[];
  migrationNotice: string | null;
}

/**
 * Lists active/suspended team members, pending invites, and seat usage for a single organization.
 */
export async function listWorkspaceTeam(organizationId: string): Promise<WorkspaceTeamSummary> {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, planTier: true },
  });

  const planTier = org?.planTier || "trial";
  const seatLimit = getSeatLimitForPlan(planTier);

  let rawMembers: Array<{
    id: string;
    name: string | null;
    email: string | null;
    role: string;
    status: string;
    createdAt: Date;
  }> = [];

  try {
    rawMembers = await prisma.user.findMany({
      where: { organizationId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) throw err;
    const fallback = await prisma.user.findMany({
      where: { organizationId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
    rawMembers = fallback.map((u) => ({ ...u, status: "active" }));
  }

  // Count assigned open conversations per agent (graceful fallback if column not yet migrated)
  const assignedCountMap = new Map<string, number>();
  try {
    const grouped = await prisma.conversation.groupBy({
      by: ["assignedUserId"],
      where: {
        organizationId,
        assignedUserId: { not: null },
      },
      _count: { _all: true },
    });
    for (const row of grouped) {
      if (row.assignedUserId) {
        assignedCountMap.set(row.assignedUserId, row._count._all);
      }
    }
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[Team] Conversation assignment count warning:", err);
    }
  }

  let invites: WorkspaceTeamInviteDTO[] = [];
  let migrationNotice: string | null = null;
  try {
    const now = new Date();
    const rawInvites = await prisma.teamInvite.findMany({
      where: {
        organizationId,
        status: "pending",
      },
      include: {
        invitedBy: { select: { email: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    invites = rawInvites
      .filter((inv) => inv.expiresAt > now)
      .map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        status: inv.status,
        expiresAt: inv.expiresAt.toISOString(),
        createdAt: inv.createdAt.toISOString(),
        invitedByEmail: inv.invitedBy?.email ?? null,
      }));
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      migrationNotice =
        "Team invitations require the latest database migration (`TeamInvite` table). Existing team members remain accessible.";
    } else {
      throw err;
    }
  }

  const members: WorkspaceTeamMemberDTO[] = rawMembers.map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email || "",
    role: m.role,
    workspaceRole: normalizeWorkspaceRole(m.role),
    status: m.status,
    createdAt: m.createdAt.toISOString(),
    assignedConversations: assignedCountMap.get(m.id) || 0,
  }));

  const usedSeats = members.filter((m) => m.status !== "suspended").length;
  const pendingSeats = invites.length;

  return {
    organizationId,
    organizationName: org?.name || "Workspace",
    planTier,
    seatLimit,
    usedSeats,
    pendingSeats,
    canInviteMore: usedSeats + pendingSeats < seatLimit,
    emailDeliveryConfigured: isEmailDeliveryConfigured(),
    members,
    invites,
    migrationNotice,
  };
}

/**
 * Creates a cryptographically signed, expiring workspace invite (SHA-256 token hash only in DB).
 */
export async function createTeamInvite(params: {
  organizationId: string;
  actorUserId: string;
  actorRole: string;
  email: string;
  role: string;
  originUrl?: string;
}): Promise<
  | {
      success: true;
      invite: WorkspaceTeamInviteDTO;
      invitePath: string;
      inviteUrl: string;
      emailDeliveryConfigured: boolean;
    }
  | { success: false; error: string; statusCode: number }
> {
  if (!canManageWorkspaceTeam(params.actorRole)) {
    return {
      success: false,
      error: "Only workspace owners and admins can invite team members.",
      statusCode: 403,
    };
  }

  const email = params.email.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: "Please enter a valid email address.", statusCode: 400 };
  }

  const targetRole = params.role.trim().toLowerCase();
  if (!isValidInviteRole(targetRole)) {
    return {
      success: false,
      error: "Invited role must be either 'admin' or 'agent'.",
      statusCode: 400,
    };
  }

  const summary = await listWorkspaceTeam(params.organizationId);
  if (summary.migrationNotice) {
    return {
      success: false,
      error: "Team invitations require applying the latest database migration first.",
      statusCode: 503,
    };
  }

  if (!summary.canInviteMore) {
    return {
      success: false,
      error: `Seat limit reached (${summary.usedSeats + summary.pendingSeats}/${summary.seatLimit} seats on your ${summary.planTier} plan). Upgrade your plan or revoke a pending invite.`,
      statusCode: 403,
    };
  }

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, organizationId: true },
  });
  if (existingUser) {
    if (existingUser.organizationId === params.organizationId) {
      return {
        success: false,
        error: "This person is already a member of your workspace.",
        statusCode: 409,
      };
    }
    return {
      success: false,
      error: "An account with this email already belongs to another workspace.",
      statusCode: 409,
    };
  }

  const now = new Date();
  const existingInvite = await prisma.teamInvite.findFirst({
    where: {
      organizationId: params.organizationId,
      email,
      status: "pending",
      expiresAt: { gt: now },
    },
    select: { id: true },
  });
  if (existingInvite) {
    return {
      success: false,
      error: "An active invitation has already been created for this email. Copy the link or revoke it first.",
      statusCode: 409,
    };
  }

  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

  const created = await prisma.teamInvite.create({
    data: {
      organizationId: params.organizationId,
      email,
      role: targetRole,
      tokenHash,
      invitedByUserId: params.actorUserId,
      status: "pending",
      expiresAt,
    },
    include: {
      invitedBy: { select: { email: true } },
    },
  });

  await recordAuditLog({
    actorId: params.actorUserId,
    action: "team.invite_created",
    targetType: "team_invite",
    targetId: created.id,
    organizationId: params.organizationId,
    metadata: { email, role: targetRole, expiresAt: expiresAt.toISOString() },
  });

  const invitePath = `/invite/${rawToken}`;
  const cleanOrigin = (params.originUrl || "").replace(/\/+$/, "");
  const inviteUrl = cleanOrigin ? `${cleanOrigin}${invitePath}` : invitePath;

  return {
    success: true,
    invite: {
      id: created.id,
      email: created.email,
      role: created.role,
      status: created.status,
      expiresAt: created.expiresAt.toISOString(),
      createdAt: created.createdAt.toISOString(),
      invitedByEmail: created.invitedBy?.email ?? null,
    },
    invitePath,
    inviteUrl,
    emailDeliveryConfigured: isEmailDeliveryConfigured(),
  };
}

/**
 * Revokes a pending invite belonging to the actor's organization.
 */
export async function revokeTeamInvite(params: {
  organizationId: string;
  actorUserId: string;
  actorRole: string;
  inviteId: string;
}): Promise<{ success: true } | { success: false; error: string; statusCode: number }> {
  if (!canManageWorkspaceTeam(params.actorRole)) {
    return {
      success: false,
      error: "Only workspace owners and admins can revoke invitations.",
      statusCode: 403,
    };
  }

  const invite = await prisma.teamInvite.findFirst({
    where: { id: params.inviteId, organizationId: params.organizationId },
    select: { id: true, email: true, status: true },
  });

  if (!invite) {
    return { success: false, error: "Invitation not found in your workspace.", statusCode: 404 };
  }

  await prisma.teamInvite.update({
    where: { id: invite.id },
    data: { status: "revoked" },
  });

  await recordAuditLog({
    actorId: params.actorUserId,
    action: "team.invite_revoked",
    targetType: "team_invite",
    targetId: invite.id,
    organizationId: params.organizationId,
    metadata: { email: invite.email },
  });

  return { success: true };
}

/**
 * Validates an invitation token without consuming it (for `/invite/[token]` preview).
 */
export async function validateTeamInviteToken(rawToken: string): Promise<
  | {
      valid: true;
      invite: {
        id: string;
        email: string;
        role: string;
        organizationName: string;
        expiresAt: string;
      };
    }
  | { valid: false; error: string }
> {
  const trimmed = (rawToken || "").trim();
  if (!trimmed || trimmed.length < 32) {
    return { valid: false, error: "Invalid invitation link." };
  }

  const tokenHash = hashInviteToken(trimmed);
  let invite;
  try {
    invite = await prisma.teamInvite.findUnique({
      where: { tokenHash },
      include: {
        organization: { select: { name: true } },
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return { valid: false, error: "Workspace invitations are awaiting database migration." };
    }
    throw err;
  }

  if (!invite) {
    return { valid: false, error: "This invitation link is invalid or has been revoked." };
  }

  if (invite.status === "accepted") {
    return { valid: false, error: "This invitation has already been accepted. Please sign in." };
  }

  if (invite.status !== "pending") {
    return { valid: false, error: "This invitation is no longer active." };
  }

  if (invite.expiresAt <= new Date()) {
    await prisma.teamInvite
      .update({ where: { id: invite.id }, data: { status: "expired" } })
      .catch(() => {});
    return { valid: false, error: "This invitation has expired. Ask your workspace admin for a new invite." };
  }

  return {
    valid: true,
    invite: {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      organizationName: invite.organization?.name || "Wafilow Workspace",
      expiresAt: invite.expiresAt.toISOString(),
    },
  };
}

/**
 * Atomically accepts a workspace invitation, creating the member account and marking the invite used once.
 */
export async function acceptTeamInvite(params: {
  rawToken: string;
  name: string;
  password: string;
}): Promise<
  | { success: true; user: { id: string; email: string; role: string; organizationId: string } }
  | { success: false; error: string; statusCode: number }
> {
  const cleanName = params.name.trim();
  if (!cleanName || cleanName.length < 2) {
    return { success: false, error: "Please enter your full name.", statusCode: 400 };
  }
  if (!params.password || params.password.length < 8) {
    return {
      success: false,
      error: "Password must be at least 8 characters long.",
      statusCode: 400,
    };
  }

  const trimmed = (params.rawToken || "").trim();
  if (!trimmed || trimmed.length < 32) {
    return { success: false, error: "Invalid invitation token.", statusCode: 400 };
  }

  const tokenHash = hashInviteToken(trimmed);
  const hashedPassword = await bcrypt.hash(params.password, 12);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const invite = await tx.teamInvite.findUnique({
        where: { tokenHash },
      });

      if (!invite || invite.status !== "pending") {
        throw new Error("INVITE_INVALID");
      }
      if (invite.expiresAt <= new Date()) {
        await tx.teamInvite.update({
          where: { id: invite.id },
          data: { status: "expired" },
        });
        throw new Error("INVITE_EXPIRED");
      }

      // Single-use atomic claim (prevents parallel double-acceptance race)
      const claimed = await tx.teamInvite.updateMany({
        where: { id: invite.id, status: "pending" },
        data: { status: "accepted", acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new Error("INVITE_ALREADY_USED");
      }

      const existing = await tx.user.findUnique({
        where: { email: invite.email },
        select: { id: true },
      });
      if (existing) {
        throw new Error("EMAIL_EXISTS");
      }

      const safeRole = isValidInviteRole(invite.role) ? invite.role : "agent";

      const createdUser = await tx.user.create({
        data: {
          name: cleanName,
          email: invite.email,
          password: hashedPassword,
          role: safeRole,
          status: "active",
          organizationId: invite.organizationId,
        },
        select: {
          id: true,
          email: true,
          role: true,
          organizationId: true,
        },
      });

      return createdUser;
    });

    await recordAuditLog({
      actorId: result.id,
      action: "team.invite_accepted",
      targetType: "user",
      targetId: result.id,
      organizationId: result.organizationId || undefined,
      metadata: { email: result.email, role: result.role },
    });

    return {
      success: true,
      user: {
        id: result.id,
        email: result.email || "",
        role: result.role,
        organizationId: result.organizationId || "",
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg === "INVITE_INVALID" || msg === "INVITE_ALREADY_USED") {
      return {
        success: false,
        error: "This invitation has already been used or revoked.",
        statusCode: 409,
      };
    }
    if (msg === "INVITE_EXPIRED") {
      return {
        success: false,
        error: "This invitation has expired. Ask your workspace admin for a fresh invite link.",
        statusCode: 410,
      };
    }
    if (msg === "EMAIL_EXISTS") {
      return {
        success: false,
        error: "An account with this email already exists. Please sign in instead.",
        statusCode: 409,
      };
    }
    throw err;
  }
}

/**
 * Updates a workspace member's role (strictly tenant-isolated, protects owners & self-demotion).
 */
export async function updateTeamMemberRole(params: {
  organizationId: string;
  actorUserId: string;
  actorRole: string;
  memberId: string;
  newRole: string;
}): Promise<{ success: true } | { success: false; error: string; statusCode: number }> {
  if (!canManageWorkspaceTeam(params.actorRole)) {
    return {
      success: false,
      error: "Only workspace owners and admins can change member roles.",
      statusCode: 403,
    };
  }

  if (params.actorUserId === params.memberId) {
    return {
      success: false,
      error: "You cannot change your own role.",
      statusCode: 400,
    };
  }

  const targetRole = params.newRole.trim().toLowerCase();
  if (!isValidInviteRole(targetRole)) {
    return {
      success: false,
      error: "Role must be either 'admin' or 'agent'.",
      statusCode: 400,
    };
  }

  const target = await prisma.user.findFirst({
    where: { id: params.memberId, organizationId: params.organizationId },
    select: { id: true, email: true, role: true },
  });

  if (!target) {
    return { success: false, error: "Team member not found in your workspace.", statusCode: 404 };
  }

  const targetNorm = normalizeWorkspaceRole(target.role);
  if (targetNorm === "owner" || targetNorm === "super_admin") {
    return {
      success: false,
      error: "Workspace owners cannot be demoted from the team screen.",
      statusCode: 403,
    };
  }

  try {
    await prisma.user.update({
      where: { id: target.id },
      data: {
        role: targetRole,
        sessionVersion: { increment: 1 },
      },
      select: { id: true },
    });
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) throw err;
    await prisma.user.update({
      where: { id: target.id },
      data: { role: targetRole },
      select: { id: true },
    });
  }

  await recordAuditLog({
    actorId: params.actorUserId,
    action: "team.member_role_updated",
    targetType: "user",
    targetId: target.id,
    organizationId: params.organizationId,
    metadata: { email: target.email, previousRole: target.role, newRole: targetRole },
  });

  return { success: true };
}

/**
 * Suspends/removes a workspace member (unassigns their conversations and invalidates active sessions).
 */
export async function removeTeamMember(params: {
  organizationId: string;
  actorUserId: string;
  actorRole: string;
  memberId: string;
}): Promise<{ success: true } | { success: false; error: string; statusCode: number }> {
  if (!canManageWorkspaceTeam(params.actorRole)) {
    return {
      success: false,
      error: "Only workspace owners and admins can remove team members.",
      statusCode: 403,
    };
  }

  if (params.actorUserId === params.memberId) {
    return {
      success: false,
      error: "You cannot remove your own account from the workspace.",
      statusCode: 400,
    };
  }

  const target = await prisma.user.findFirst({
    where: { id: params.memberId, organizationId: params.organizationId },
    select: { id: true, email: true, role: true },
  });

  if (!target) {
    return { success: false, error: "Team member not found in your workspace.", statusCode: 404 };
  }

  const targetNorm = normalizeWorkspaceRole(target.role);
  if (targetNorm === "owner" || targetNorm === "super_admin") {
    return {
      success: false,
      error: "Workspace owners cannot be removed from the team screen.",
      statusCode: 403,
    };
  }

  // Unassign any conversations currently assigned to this member
  await prisma.conversation
    .updateMany({
      where: { organizationId: params.organizationId, assignedUserId: target.id },
      data: { assignedUserId: null },
    })
    .catch(() => {});

  // Detach from workspace & mark suspended + bump sessionVersion to immediately revoke JWT
  try {
    await prisma.user.update({
      where: { id: target.id },
      data: {
        status: "suspended",
        sessionVersion: { increment: 1 },
      },
      select: { id: true },
    });
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) throw err;
    await prisma.user.update({
      where: { id: target.id },
      data: { organizationId: null },
      select: { id: true },
    });
  }

  await recordAuditLog({
    actorId: params.actorUserId,
    action: "team.member_removed",
    targetType: "user",
    targetId: target.id,
    organizationId: params.organizationId,
    metadata: { email: target.email, role: target.role },
  });

  return { success: true };
}
