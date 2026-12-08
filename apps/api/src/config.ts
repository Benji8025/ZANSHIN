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
  // Recordatorios automáticos. «simulado» no envía nada a internet (desarrollo y pruebas).
  MESSAGING_DRIVER: z.enum(['simulado', 'real']).default('simulado'),
  REMINDER_WORKER: z.enum(['on', 'off']).default('on'),
  REMINDER_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_TEMPLATE: z.string().default('recordatorio_cita'),
  WHATSAPP_TEMPLATE_LANG: z.string().default('es_MX'),
  WHATSAPP_APP_SECRET: z.string().optional(),       // firma de los webhooks (X-Hub-Signature-256)
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),     // alta del webhook en Meta
  BREVO_API_KEY: z.string().optional(),
  EMAIL_FROM: z.email().optional(),
  EMAIL_FROM_NAME: z.string().default('Recordatorios'),
  // Facturación (CFDI 4.0).
  //  «portal»: el sistema prepara la solicitud, Recepción la emite en el portal del SAT y sube el XML (por omisión).
  //  «pac»: timbrado directo con un PAC (PAC_DRIVER). «simulado» genera un XML de prueba sin validez fiscal.
  INVOICE_MODE: z.enum(['portal', 'pac']).default('portal'),
  PAC_DRIVER: z.enum(['simulado', 'facturama']).default('simulado'),
  PAC_SANDBOX: z.enum(['true', 'false']).default('true'),
  FACTURAMA_USER: z.string().optional(),
  FACTURAMA_PASSWORD: z.string().optional(),
});

export type AppConfig = z.infer<typeof schema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Una variable vacía (`JITSI_DOMAIN=` en el archivo de entorno) cuenta como no definida.
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    throw new Error('Configuración inválida:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  }
  return parsed.data;
}
