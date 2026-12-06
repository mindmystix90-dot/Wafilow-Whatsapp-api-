import crypto from "crypto";

/**
 * Dedicated AES-256-GCM encryption helper for central Wafilow AI provider credentials.
 *
 * Security invariants:
 * - Encryption key MUST come strictly from server environment variables
 *   (`AI_CREDENTIALS_ENCRYPTION_KEY` preferred, falling back to `ENCRYPTION_KEY`).
 * - NEVER falls back to a hardcoded secret string.
 * - NEVER stores plaintext credentials.
 * - NEVER logs or returns raw credentials.
 */

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96-bit recommended nonce for GCM
const PREFIX = "ai-enc:v1:";

export function hasAICredentialEncryptionKey(
  env: Record<string, string | undefined> = process.env
): boolean {
  const secret = (env.AI_CREDENTIALS_ENCRYPTION_KEY || env.ENCRYPTION_KEY || "").trim();
  return secret.length >= 16;
}

function deriveEncryptionKey(
  env: Record<string, string | undefined> = process.env
): Buffer {
  const secret = (env.AI_CREDENTIALS_ENCRYPTION_KEY || env.ENCRYPTION_KEY || "").trim();
  if (secret.length < 16) {
    throw new Error(
      "Central credential encryption key is not configured on the server (set AI_CREDENTIALS_ENCRYPTION_KEY or ENCRYPTION_KEY with at least 16 characters)."
    );
  }
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

/**
 * Encrypts a central AI provider API key using AES-256-GCM.
 * Fails closed if no server-side encryption key is configured.
 */
export function encryptAICredential(
  plainKey: string,
  env: Record<string, string | undefined> = process.env
): string {
  const cleaned = String(plainKey || "").trim();
  if (!cleaned) {
    throw new Error("Credential value must not be empty.");
  }
  const key = deriveEncryptionKey(env);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(cleaned, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");
  return `${PREFIX}${iv.toString("hex")}:${authTag}:${encrypted}`;
}

/**
 * Decrypts a stored central AI provider API key.
 * Rejects plaintext values — only valid `ai-enc:v1:` AES-256-GCM payloads are accepted.
 */
export function decryptAICredential(
  ciphertext: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (!ciphertext || typeof ciphertext !== "string") {
    return null;
  }
  if (!ciphertext.startsWith(PREFIX)) {
    // Strictly refuse plaintext credentials at rest
    return null;
  }
  const parts = ciphertext.slice(PREFIX.length).split(":");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const [ivHex, authTagHex, cipherHex] = parts;
    const key = deriveEncryptionKey(env);
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(authTagHex, "hex");
    if (iv.length !== IV_LENGTH || authTag.length !== 16) {
      return null;
    }
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(cipherHex, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted.trim() || null;
  } catch {
    // Never log ciphertext or raw exception details
    return null;
  }
}

/**
 * Produces a non-reversible masked indicator suitable ONLY for Super Admin display.
 * Never reveals prefixes or enough characters to reconstruct the credential.
 */
export function maskAICredential(plainKey: string | null | undefined): string | null {
  const cleaned = String(plainKey || "").trim();
  if (!cleaned) return null;
  if (cleaned.length < 12) {
    return "••••••••";
  }
  return `••••••••${cleaned.slice(-4)}`;
}
