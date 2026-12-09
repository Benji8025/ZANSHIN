import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';

export interface OutboundMessage {
  channel: 'WHATSAPP' | 'EMAIL';
  /** Celular en formato 52XXXXXXXXXX o correo. */
  to: string;
  subject: string;
  /** Texto completo (correo y registro). En WhatsApp se envía la plantilla aprobada con `params`. */
  text: string;
  /** Parámetros de la plantilla de WhatsApp, en orden ({{1}}, {{2}}, …). */
  params: string[];
  /** Sufijo del botón de enlace de la plantilla (el código de confirmación). */
  linkSuffix: string;
  /** Solo correo: archivos adjuntos (p. ej. PDF y XML de una factura). */
  attachments?: { name: string; content: Buffer }[];
}

export class SendError extends Error {
  constructor(message: string, readonly permanent = false) { super(message); }
}

const WA_API = 'https://graph.facebook.com/v21.0';
const BREVO_API = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 10_000;

/**
 * Envío de mensajes. En modo «simulado» (desarrollo y pruebas) no sale nada a internet:
 * los mensajes quedan en `outbox`. En modo «real» usa WhatsApp Cloud API y Brevo.
 * Un destinatario con «falla» en el contacto simula un error (solo en modo simulado).
 */
@Injectable()
export class MessagingService {
  private readonly logger = new Logger('Mensajería');
  readonly outbox: (OutboundMessage & { providerId: string; at: Date })[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get mode() { return this.config.MESSAGING_DRIVER; }

  /** Qué canales pueden enviar automáticamente. */
  channels() {
    if (this.mode === 'simulado') return { WHATSAPP: true, EMAIL: true };
    const c = this.config;
    return { WHATSAPP: !!(c.WHATSAPP_PHONE_NUMBER_ID && c.WHATSAPP_TOKEN), EMAIL: !!(c.BREVO_API_KEY && c.EMAIL_FROM) };
  }

  async send(m: OutboundMessage): Promise<{ providerId: string }> {
    if (this.mode === 'simulado') {
      if (m.to.includes('falla')) throw new SendError('Fallo simulado del proveedor');
      const providerId = `sim-${randomUUID()}`;
      this.outbox.push({ ...m, providerId, at: new Date() });
      if (this.outbox.length > 200) this.outbox.splice(0, this.outbox.length - 200);
      this.logger.log(`[simulado] ${m.channel} a ${m.to.replace(/.(?=.{4})/g, '•')}`);
      return { providerId };
    }
    if (!this.channels()[m.channel]) throw new SendError(`${m.channel === 'WHATSAPP' ? 'WhatsApp' : 'El correo'} no está configurado en el servidor`, true);
    return m.channel === 'WHATSAPP' ? this.whatsapp(m) : this.email(m);
  }

  private async post(url: string, headers: Record<string, string>, body: unknown) {
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new SendError(`Sin conexión con el proveedor: ${(e as Error).message}`.slice(0, 300));
    }
    const data = await res.json().catch(() => ({})) as any;
    if (!res.ok) {
      const detail = data?.error?.message ?? data?.message ?? res.statusText;
      // 4xx (salvo 429) no mejora reintentando: número inválido, plantilla no aprobada, etc.
      throw new SendError(`El proveedor rechazó el mensaje (${res.status}): ${detail}`.slice(0, 300), res.status >= 400 && res.status < 500 && res.status !== 429);
    }
    return data;
  }

  private async whatsapp(m: OutboundMessage) {
    const c = this.config;
    const data = await this.post(`${WA_API}/${c.WHATSAPP_PHONE_NUMBER_ID}/messages`, { authorization: `Bearer ${c.WHATSAPP_TOKEN}` }, {
      messaging_product: 'whatsapp', to: m.to, type: 'template',
      template: {
        name: c.WHATSAPP_TEMPLATE, language: { code: c.WHATSAPP_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'CONFIRMAR' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'CANCELAR' }] },
          { type: 'button', sub_type: 'url', index: '2', parameters: [{ type: 'text', text: m.linkSuffix }] },
        ],
      },
    });
    const id = data?.messages?.[0]?.id;
    if (!id) throw new SendError('WhatsApp no devolvió el identificador del mensaje');
    return { providerId: String(id) };
  }

  private async email(m: OutboundMessage) {
    const c = this.config;
    const data = await this.post(BREVO_API, { 'api-key': c.BREVO_API_KEY! }, {
      sender: { email: c.EMAIL_FROM, name: c.EMAIL_FROM_NAME }, to: [{ email: m.to }], subject: m.subject, textContent: m.text,
      ...(m.attachments?.length ? { attachment: m.attachments.map((a) => ({ name: a.name, content: a.content.toString('base64') })) } : {}),
    });
    return { providerId: String(data?.messageId ?? `brevo-${randomUUID()}`) };
  }
}
