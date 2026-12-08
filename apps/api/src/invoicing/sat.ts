/**
 * Catálogos y reglas del SAT para CFDI 4.0 que usa la clínica (solo lo necesario).
 * Las combinaciones régimen–uso siguen el catálogo c_UsoCFDI; conviene revisarlas con el contador.
 */

export const REGIMES: Record<string, { label: string; pf: boolean; pm: boolean }> = {
  '601': { label: 'General de Ley Personas Morales', pf: false, pm: true },
  '603': { label: 'Personas Morales con Fines no Lucrativos', pf: false, pm: true },
  '605': { label: 'Sueldos y Salarios e Ingresos Asimilados a Salarios', pf: true, pm: false },
  '606': { label: 'Arrendamiento', pf: true, pm: false },
  '607': { label: 'Régimen de Enajenación o Adquisición de Bienes', pf: true, pm: false },
  '608': { label: 'Demás ingresos', pf: true, pm: false },
  '610': { label: 'Residentes en el Extranjero sin Establecimiento Permanente en México', pf: true, pm: true },
  '611': { label: 'Ingresos por Dividendos (socios y accionistas)', pf: true, pm: false },
  '612': { label: 'Personas Físicas con Actividades Empresariales y Profesionales', pf: true, pm: false },
  '614': { label: 'Ingresos por intereses', pf: true, pm: false },
  '615': { label: 'Régimen de los ingresos por obtención de premios', pf: true, pm: false },
  '616': { label: 'Sin obligaciones fiscales', pf: true, pm: false },
  '620': { label: 'Sociedades Cooperativas de Producción que optan por diferir sus ingresos', pf: false, pm: true },
  '621': { label: 'Incorporación Fiscal', pf: true, pm: false },
  '622': { label: 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras', pf: false, pm: true },
  '623': { label: 'Opcional para Grupos de Sociedades', pf: false, pm: true },
  '624': { label: 'Coordinados', pf: false, pm: true },
  '625': { label: 'Actividades Empresariales con ingresos a través de Plataformas Tecnológicas', pf: true, pm: false },
  '626': { label: 'Régimen Simplificado de Confianza', pf: true, pm: true },
};

export const CFDI_USES: Record<string, { label: string; regimes: string[] | 'all' }> = {
  D01: { label: 'Honorarios médicos, dentales y gastos hospitalarios', regimes: ['605', '606', '607', '608', '611', '612', '614', '615', '625'] },
  G03: { label: 'Gastos en general', regimes: ['601', '603', '606', '612', '620', '621', '622', '623', '624', '625', '626'] },
  S01: { label: 'Sin efectos fiscales', regimes: 'all' },
};

/** Forma de pago del SAT. «Otro» no tiene equivalente válido en una factura pagada (PUE). */
export const PAYMENT_FORM: Record<string, string | null> = {
  EFECTIVO: '01', TRANSFERENCIA: '03', TARJETA_CREDITO: '04', TARJETA_DEBITO: '28', OTRO: null,
};

export const PUBLIC_RFC = 'XAXX010101000';
export const UNIT_SERVICE = { key: 'E48', name: 'Unidad de servicio' };
export const GLOBAL_ITEM = { productKey: '01010101', unitKey: 'ACT', unitName: 'Actividad', description: 'Venta' };
export const IVA_RATE = 0.16;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Precios con IVA incluido (los que paga el paciente): separa base e impuesto sin perder el centavo. */
export function splitTax(total: number, tax: 'IVA16' | 'EXENTO') {
  if (tax === 'EXENTO') return { subtotal: round2(total), iva: 0, total: round2(total) };
  const subtotal = round2(total / (1 + IVA_RATE));
  return { subtotal, iva: round2(total - subtotal), total: round2(total) };
}

/** Problemas de los datos fiscales del receptor, en palabras de Recepción. Vacío si están bien. */
export function receiverProblems(r: { rfc: string; taxRegime: string; cfdiUse: string }): string[] {
  const out: string[] = [];
  const pf = r.rfc.length === 13, pm = r.rfc.length === 12;
  if (r.rfc === PUBLIC_RFC) out.push('El RFC genérico de público en general no se usa en facturas a nombre de alguien: esos pagos van en la factura global');
  else if (r.rfc.startsWith('XEXX')) out.push('Las facturas a extranjeros no están habilitadas');
  const regime = REGIMES[r.taxRegime];
  if (!regime) out.push('Régimen fiscal desconocido');
  else if ((pf && !regime.pf) || (pm && !regime.pm)) out.push(`El régimen ${r.taxRegime} no corresponde a una persona ${pf ? 'física' : 'moral'} (revisa el RFC)`);
  const use = CFDI_USES[r.cfdiUse];
  if (!use) out.push('Uso de CFDI no disponible');
  else if (use.regimes !== 'all' && !use.regimes.includes(r.taxRegime)) {
    out.push(`El uso ${r.cfdiUse} no es válido con el régimen ${r.taxRegime}${r.taxRegime === '616' ? ': usa S01 (sin efectos fiscales)' : ''}`);
  }
  return out;
}

/** Enlace de verificación del SAT que va en el QR de la representación impresa. */
export function satVerifyUrl(i: { uuid: string; emitterRfc: string; receiverRfc: string; total: number; sealTail: string }) {
  const tt = i.total.toFixed(6).replace(/^(\d+)/, (m) => m.padStart(10, '0'));
  const q = `id=${i.uuid.toUpperCase()}&re=${encodeURIComponent(i.emitterRfc)}&rr=${encodeURIComponent(i.receiverRfc)}&tt=${tt}&fe=${encodeURIComponent(i.sealTail)}`;
  return `https://verificacfdi.facturaelectronica.sat.gob.mx/default.aspx?${q}`;
}
