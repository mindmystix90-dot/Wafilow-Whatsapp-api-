import { z } from "zod";

/**
 * Strictly allowlisted customer-editable AI behavior schema.
 * Rejects any attempt to submit `provider`, `model`, `apiKey`, `credential`,
 * `providerOverride`, `modelOverride`, `monthlyTokenLimit`, `monthlyRequestLimit`,
 * or any unrecognized field.
 */
export const customerUpdateConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    chatbotEnabled: z.boolean().optional(),
    assistantName: z.string().trim().min(1).max(80).optional(),
    personality: z.string().trim().min(1).max(600).optional(),
    language: z.string().trim().min(1).max(60).optional(),
    tone: z.enum(["professional", "friendly", "concise", "formal"]).optional(),
    businessDescription: z.string().max(4000).optional(),
    policies: z.string().max(4000).optional(),
    productsServices: z.string().max(4000).optional(),
    fallbackResponse: z.string().trim().min(1).max(1000).optional(),
    handoffEnabled: z.boolean().optional(),
    handoffKeywords: z.string().max(500).optional(),
    handoffMessage: z.string().trim().min(1).max(1000).optional(),
    answerMode: z.enum(["all_messages", "unassigned_only", "outside_hours_only"]).optional(),
    operatingHours: z.string().trim().min(1).max(120).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    allowedBehavior: z.string().max(1500).optional(),
    templateOutsideWindow: z.string().max(128).optional(),
  })
  .strict();

export function parseCustomerAIConfigUpdatePayload(body: unknown) {
  return customerUpdateConfigSchema.safeParse(body);
}
