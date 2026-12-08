import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  MASTER_KEY_V1: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'MASTER_KEY_V1 debe ser de 32 bytes en base64',
  }),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(20),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(12),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  PORT: z.coerce.number().int().default(4000),
  // Videollamada (Jitsi propio con autenticación JWT). Sin estas tres variables la videollamada queda desactivada.
  JITSI_DOMAIN: z.string().regex(/^[a-z0-9.-]+(:\d+)?$/i, 'Solo el dominio, sin https://').optional(),
  JITSI_APP_ID: z.string().min(1).optional(),
  JITSI_APP_SECRET: z.string().min(32, 'Usa un secreto de al menos 32 caracteres').optional(),
});

export type AppConfig = z.infer<typeof schema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error('Configuración inválida:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  }
  return parsed.data;
}
