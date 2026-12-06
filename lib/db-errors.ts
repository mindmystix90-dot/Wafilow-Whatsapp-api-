/**
 * Database Error Classification Utilities
 *
 * Dedicated, zero-dependency module decoupled from authentication providers,
 * environment secret assertions, and NextAuth initialization lifecycle.
 */

/**
 * Detects whether a database error is specifically due to a missing column (Prisma P2022 or PostgreSQL 42703),
 * indicating that the database is running on the pre-migration baseline schema.
 * Strictly excludes P2021 (missing table), connection errors, and avoids broad substring matching.
 */
export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as {
    code?: unknown;
    meta?: Record<string, unknown>;
    cause?: { code?: unknown; meta?: Record<string, unknown>; message?: string };
    message?: string;
  };

  // Strictly exclude missing table errors (Prisma P2021 or PostgreSQL 42P01)
  if (err.code === "P2021" || err.code === "42P01") return false;
  if (err.cause?.code === "P2021" || err.cause?.code === "42P01") return false;

  // Standard Prisma missing column error code
  if (err.code === "P2022") return true;
  if (err.cause?.code === "P2022") return true;

  // Direct PostgreSQL driver SQLSTATE for undefined_column (e.g. pg, postgres.js, Neon serverless)
  if (err.code === "42703") return true;
  if (err.cause?.code === "42703") return true;

  // Structured metadata from database wrappers or driver errors
  if (err.meta && typeof err.meta === "object") {
    if (
      err.meta.code === "42703" ||
      err.meta.database_error_code === "42703" ||
      err.meta.originalCode === "42703"
    ) {
      return true;
    }
  }

  // Check Prisma error message if code was stripped during serialization or error wrapping
  if (typeof err.message === "string") {
    // Only match confirmed missing column errors, never table or syntax errors
    if (
      err.message.includes("The column") &&
      err.message.includes("does not exist in the current database")
    ) {
      return true;
    }
    if (err.message.includes("42703") && !err.message.includes("42P01")) {
      return true;
    }
  }

  return false;
}

/**
 * Detects whether a database error is caused by a missing table OR a missing column
 * (Prisma P2021 / P2022 or PostgreSQL SQLSTATE 42P01 / 42703).
 * Used for schema-resilient fail-safe degradation when additive migrations have not yet been applied.
 */
export function isMissingTableOrColumnError(error: unknown): boolean {
  if (isMissingColumnError(error)) return true;
  if (!error || typeof error !== "object") return false;

  const err = error as {
    code?: unknown;
    meta?: Record<string, unknown>;
    cause?: { code?: unknown; meta?: Record<string, unknown>; message?: string };
    message?: string;
  };

  // Standard Prisma missing table code or PostgreSQL undefined_table SQLSTATE
  if (err.code === "P2021" || err.code === "42P01") return true;
  if (err.cause?.code === "P2021" || err.cause?.code === "42P01") return true;

  if (err.meta && typeof err.meta === "object") {
    const metaCodes = [err.meta.code, err.meta.database_error_code, err.meta.originalCode];
    if (metaCodes.includes("42P01") || metaCodes.includes("42703")) {
      return true;
    }
  }

  if (typeof err.message === "string") {
    if (
      err.message.includes("The table") &&
      err.message.includes("does not exist in the current database")
    ) {
      return true;
    }
    if (
      err.message.includes("relation") &&
      err.message.includes("does not exist")
    ) {
      return true;
    }
    if (err.message.includes("42P01") || err.message.includes("P2021")) {
      return true;
    }
  }

  return false;
}

/**
 * Detects whether an error originated from Prisma or PostgreSQL so raw schema details,
 * table/column names, or invocation traces are never exposed in customer-facing API responses.
 */
export function isDatabaseError(error: unknown): boolean {
  if (isMissingTableOrColumnError(error)) return true;
  if (!error || typeof error !== "object") return false;

  const err = error as { name?: string; code?: unknown; message?: string };
  if (typeof err.name === "string" && err.name.toLowerCase().includes("prisma")) {
    return true;
  }
  if (typeof err.code === "string" && /^P\d{4}$/.test(err.code)) {
    return true;
  }
  if (typeof err.message === "string") {
    const m = err.message;
    if (
      m.includes("Invalid `prisma.") ||
      m.includes("Invalid prisma.") ||
      m.includes("PrismaClient") ||
      m.includes("does not exist in the current database") ||
      m.includes("Can't reach database server") ||
      m.includes("ECONNREFUSED") ||
      m.includes("Timed out fetching a new connection")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Converts unknown runtime/database errors into safe, user-appropriate HTTP status and message.
 * Never leaks Prisma invocation strings, SQL errors, or column names to clients.
 */
export function sanitizeErrorForClient(
  error: unknown,
  fallbackMessage = "An unexpected error occurred. Please try again."
): { message: string; statusCode: number } {
  if (isMissingTableOrColumnError(error)) {
    return {
      message:
        "A database update is pending for this feature. Please contact your administrator or try again shortly.",
      statusCode: 503,
    };
  }
  if (isDatabaseError(error)) {
    return {
      message: "Service is temporarily unavailable. Please try again in a moment.",
      statusCode: 503,
    };
  }
  if (error instanceof Error && error.message) {
    return {
      message: error.message,
      statusCode: 500,
    };
  }
  return {
    message: fallbackMessage,
    statusCode: 500,
  };
}


