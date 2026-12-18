import { z } from "zod";

export const profileInputSchema = z.object({
  id: z.string().uuid().optional(),
  label: z.string().trim().min(1),
  host: z.string().trim().min(1),
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().min(1),
  authType: z.enum(["password", "privateKey"]),
  group: z.string().trim().nullable().optional().transform((value) => value || null),
}).strict();

export const connectionProfileSchema = profileInputSchema.extend({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lastConnectedAt: z.string().datetime().nullable(),
});

export const connectionSummarySchema = connectionProfileSchema.extend({
  state: z.enum(["connected", "disconnected"]),
  terminalState: z.enum(["connected", "disconnected"]),
  agentState: z.enum(["connected", "disconnected"]),
});

export const connectionSecretSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("password"), password: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("privateKey"),
    privateKey: z.string().trim().min(1),
    passphrase: z.string().optional(),
  }).strict(),
]);

export const storedConnectionSchema = z.object({
  profile: connectionProfileSchema,
  protectedSecret: z.string().min(1),
}).strict();

export type ProfileInput = z.infer<typeof profileInputSchema>;

export type ConnectionProfile = z.infer<typeof connectionProfileSchema>;

export type ConnectionMetadata = ConnectionProfile;

export type ConnectionSummary = z.infer<typeof connectionSummarySchema>;

export type ConnectionSecret = z.infer<typeof connectionSecretSchema>;

export type StoredConnection = z.infer<typeof storedConnectionSchema>;

export function validateProfileInput(value: unknown): ProfileInput {
  try {
    return profileInputSchema.parse(value);
  } catch {
    throw new Error("Invalid SSH connection profile");
  }
}

export function validateConnectionSecret(value: unknown, authType: ProfileInput["authType"]): ConnectionSecret {
  const parsed = connectionSecretSchema.safeParse(value);
  if (parsed.success && parsed.data.kind === authType) return parsed.data;
  throw new Error("A matching SSH credential is required");
}
