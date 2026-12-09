import { BadGatewayException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';
import { CfdiDraft, Stamp, cfdiXml } from './cfdi';

export type CancelResult = { status: 'CANCELADA' | 'CANCELACION_PENDIENTE' };

const TIMEOUT_MS = 30_000;

/**
 * Proveedor Autorizado de Certificación (PAC).
 *  - «simulado»: timbre falso para desarrollo y pruebas; el XML lo dice y no tiene validez fiscal.
 *  - «facturama»: API Web de Facturama (un emisor). El certificado de sello digital (CSD) de la clínica
 *    se carga en el portal de Facturama; aquí solo se usan usuario y contraseña de la API.
 *    Pendiente de probar contra su sandbox antes de usarlo en producción.
 */
@Injectable()
export class PacService {
  private readonly logger = new Logger('PAC');
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get mode() { return this.config.PAC_DRIVER; }
  get sandbox() { return this.config.PAC_SANDBOX === 'true'; }

  async stamp(d: CfdiDraft, tz: string): Promise<Stamp> {
    if (this.mode === 'simulado') return this.simulatedStamp(d, tz);
    return this.facturamaStamp(d);
  }

  async cancel(providerId: string | null, uuid: string, motive: string, replacementUuid?: string): Promise<CancelResult> {
    if (this.mode === 'simulado') return { status: 'CANCELADA' };
    if (!providerId) throw new BadGatewayException('La factura no tiene identificador del PAC');
    const q = new URLSearchParams({ type: 'issued', motive, ...(replacementUuid ? { uuidReplacement: replacementUuid } : {}) });
    const data = await this.facturama('DELETE', `/cfdi/${encodeURIComponent(providerId)}?${q}`);
    return { status: this.isCancelled(data) ? 'CANCELADA' : 'CANCELACION_PENDIENTE' };
  }

  /** Consulta si una cancelación pendiente (el receptor debe aceptarla) ya procedió. */
  async status(providerId: string | null): Promise<CancelResult | { status: 'VIGENTE' }> {
    if (this.mode === 'simulado') return { status: 'CANCELADA' };
    const data = await this.facturama('GET', `/cfdi/${encodeURIComponent(providerId ?? '')}?type=issued`);
    return this.isCancelled(data) ? { status: 'CANCELADA' } : { status: 'CANCELACION_PENDIENTE' };
  }

  // --- Simulado ---------------------------------------------------------
  private simulatedStamp(d: CfdiDraft, tz: string): Stamp {
    const uuid = randomUUID();
    const seal = `SIMULADO-SIN-VALIDEZ-FISCAL-${createHash('sha256').update(uuid).digest('base64')}`;
    const stampedAt = new Date();
    const satCert = '00000000000000000000';
    const xml = cfdiXml(d, tz, { uuid, stampedAt, seal, satCert, satSeal: 'SIMULADO' });
    return { uuid, providerId: `sim-${uuid}`, stampedAt, satCert, sealTail: seal.slice(-8), xml, simulated: true };
  }

  // --- Facturama --------------------------------------------------------
  private get base() { return this.sandbox ? 'https://apisandbox.facturama.mx' : 'https://api.facturama.mx'; }

  private async facturama(method: string, path: string, body?: unknown) {
    const c = this.config;
    if (!c.FACTURAMA_USER || !c.FACTURAMA_PASSWORD) throw new ServiceUnavailableException('La facturación no está configurada en el servidor');
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method, signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { authorization: `Basic ${Buffer.from(`${c.FACTURAMA_USER}:${c.FACTURAMA_PASSWORD}`).toString('base64')}`,
          ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new BadGatewayException(`Sin conexión con el PAC: ${(e as Error).message}`.slice(0, 300));
    }
    const data = await res.json().catch(() => ({})) as any;
    if (!res.ok) {
      const details = data?.ModelState ? Object.values(data.ModelState).flat().join(' ') : '';
      const msg = [data?.Message ?? data?.message ?? res.statusText, details].filter(Boolean).join(': ');
      this.logger.warn(`Facturama ${method} ${path.split('?')[0]} → ${res.status}`);
      throw new BadGatewayException(`El PAC rechazó la operación: ${msg}`.slice(0, 500));
    }
    return data;
  }

  private isCancelled(data: any) { return /cancel/i.test(String(data?.Status ?? data?.status ?? '')) && !/pend|proceso|request/i.test(String(data?.Status ?? '')); }

  private async facturamaStamp(d: CfdiDraft): Promise<Stamp> {
    const body = {
      Serie: d.series, Folio: d.folio, CfdiType: 'I', PaymentForm: d.paymentForm, PaymentMethod: 'PUE', Currency: 'MXN',
      ExpeditionPlace: d.emitter.zip, Exportation: '01',
      ...(d.global ? { GlobalInformation: { Periodicity: d.global.periodicity, Months: String(d.global.month).padStart(2, '0'), Year: String(d.global.year) } } : {}),
      ...(d.replaces ? { Relations: { Type: '04', Cfdis: [{ Uuid: d.replaces }] } } : {}),
      Receiver: { Rfc: d.receiver.rfc, Name: d.receiver.name, CfdiUse: d.receiver.use, FiscalRegime: d.receiver.regime, TaxZipCode: d.receiver.zip },
      Items: d.items.map((i) => ({
        ProductCode: i.productKey, IdentificationNumber: i.ident, Description: i.description, Unit: i.unitName, UnitCode: i.unitKey,
        UnitPrice: i.unitPrice, Quantity: i.quantity, Subtotal: i.subtotal, TaxObject: '02', Total: i.total,
        Taxes: [i.tax === 'IVA16'
          ? { Name: 'IVA', Rate: 0.16, Base: i.subtotal, Total: i.iva, IsRetention: false }
          : { Name: 'IVA', Rate: 0, Base: i.subtotal, Total: 0, IsRetention: false, Type: 'Exento' }],
      })),
    };
    const created = await this.facturama('POST', '/3/cfdis', body);
    const ts = created?.Complement?.TaxStamp ?? {};
    if (!created?.Id || !ts.Uuid) throw new BadGatewayException('El PAC no devolvió el folio fiscal');
    const file = await this.facturama('GET', `/cfdi/xml/issued/${encodeURIComponent(created.Id)}`);
    const xml = Buffer.from(String(file?.Content ?? ''), 'base64').toString('utf8');
    return { uuid: String(ts.Uuid).toLowerCase(), providerId: String(created.Id), stampedAt: new Date(ts.Date ?? Date.now()),
      satCert: ts.SatCertNumber ?? null, sealTail: String(ts.CfdiSign ?? '').slice(-8), xml, simulated: false };
  }
}
