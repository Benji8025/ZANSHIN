// Fase 4: pruebas psicométricas, informes de evaluación, cartas (D3) y consentimientos (D6).
import pg from 'pg';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, perez: Client, luis: Client, anon: Client;
const id: Record<string, string> = {};
const year = new Date().getFullYear();
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};

/** PNG real (trazo en diagonal) para simular la firma dibujada. */
function signaturePng(w = 300, h = 100) {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;   // escala de grises, 8 bits
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    const x = Math.floor((y / h) * w);
    for (let dx = 0; dx < 4 && x + dx < w; dx++) raw[y * (w + 1) + 1 + x + dx] = 0;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const firma = `data:image/png;base64,${signaturePng().toString('base64')}`;

beforeAll(async () => {
  t = await startTestApp('clinica_documentos_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  ({ id: id.perez, client: perez } = await t.createUser({ email: 'perez@c.mx', fullName: 'Juan Pérez', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dr. Juan Pérez', professionalLicense: '7654321', specialty: 'Psiquiatría' } }));
  ({ id: id.luis, client: luis } = await t.createUser({ email: 'luis@c.mx', fullName: 'Luis Mora', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Luis Mora', professionalLicense: '5555555' } }));
  anon = new Client(t.app);
  const p = await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', secondLastName: 'Mena', birthDate: '1990-03-15', sex: 'F',
    assignTo: [id.ana, id.perez] });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  id.p = p.body.id;
  const m = await rec.req('POST', '/patients', { firstName: 'Tomás', lastName: 'Ruiz', birthDate: `${year - 12}-05-01`, sex: 'M', assignTo: [id.ana],
    guardians: [{ fullName: 'Laura Mena', relationship: 'Madre', phone: '5512345678' },
      { fullName: 'Pedro Ruiz', relationship: 'Padre', phone: '5587654321', signsConsents: false }] });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  id.minor = m.body.id;
  await t.director.req('PUT', '/clinic', { name: 'Clínica Zanshin', legalName: 'Salud Mental Zanshin S.C.', address: 'Av. Reforma 100, CDMX' });
});
afterAll(async () => { await t?.stop(); });

describe('pruebas psicométricas', () => {
  it('se califican en el servidor y una respuesta de riesgo avisa al equipo', async () => {
    expect((await ana.req('GET', '/psychometrics/instruments')).body.map((i: any) => i.code)).toEqual(['PHQ9', 'GAD7', 'AUDIT', 'AAQ2', 'CFQ7', 'AFQY8', 'SCSSF', 'DASS21', 'PSWQ', 'WSAS', 'PCL5']);
    const answers = [2, 2, 1, 2, 1, 1, 1, 0, 1];
    expect((await rec.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'PHQ9', administeredOn: today(), answers })).status).toBe(403);
    expect((await luis.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'PHQ9', administeredOn: today(), answers })).status).toBe(404);
    expect((await ana.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'PHQ9', administeredOn: today(), answers: [1, 2] })).status).toBe(400);
    expect((await ana.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'PHQ9', administeredOn: '2999-01-01', answers })).status).toBe(400);
    const r = await ana.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'PHQ9', administeredOn: today(), answers, notes: 'Aplicada en sesión' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ puntaje: 11, severidad: 'Moderada' });
    expect(r.body.alertas.join(' ')).toMatch(/suicid/i);
    id.r1 = r.body.id;
    const notices = (await perez.req('GET', '/notifications')).body;
    const n = notices.find((x: any) => x.kind === 'RESULT_ALERT');
    expect(n?.title).toMatch(/requiere tu revisión/);
    expect(JSON.stringify(n)).not.toMatch(/suicid/i);   // las notificaciones no llevan contenido clínico
    const raw = await owner((c) => c.query('SELECT data_enc FROM psychometric_results WHERE id = $1', [id.r1]).then((x) => x.rows[0]));
    expect(raw.data_enc).not.toContain('sesión');
  });

  it('prueba capturada, visible para todo el equipo (D5) y para Dirección; no para Recepción', async () => {
    const c = await perez.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CAPTURADA', instrumentName: 'MMPI-2', administeredOn: today(),
      classification: 'Perfil válido', subscales: [{ name: 'D', score: '72T' }], interpretation: 'Elevación en escala de depresión.' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    id.r2 = c.body.id;
    const list = (await perez.req('GET', `/patients/${id.p}/psychometrics`)).body;
    expect(list.resultados.map((x: any) => x.nombre)).toEqual(expect.arrayContaining(['MMPI-2']));
    expect(list.resultados.find((x: any) => x.id === id.r1).respuestas).toEqual([2, 2, 1, 2, 1, 1, 1, 0, 1]);
    expect((await t.director.req('GET', `/patients/${id.p}/psychometrics`)).status).toBe(200);
    expect((await rec.req('GET', `/patients/${id.p}/psychometrics`)).status).toBe(403);
    expect((await luis.req('GET', `/patients/${id.p}/psychometrics`)).status).toBe(404);
  });

  it('archivos adjuntos y anulación con motivo (no se borra ni se edita)', async () => {
    const png = signaturePng(80, 40);
    const up = await ana.req('POST', `/psychometrics/${id.r1}/files`, { filename: 'hoja.png', mimeType: 'image/png', dataBase64: png.toString('base64') });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const dl = await perez.raw('GET', `/psychometric-files/${up.body.id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(png)).toBe(true);
    expect((await perez.req('POST', `/psychometrics/${id.r1}/void`, { reason: 'Aplicada por error' })).status).toBe(403);
    expect((await ana.req('POST', `/psychometrics/${id.r1}/void`, { reason: 'x' })).status).toBe(400);
    expect((await ana.req('POST', `/psychometrics/${id.r1}/void`, { reason: 'Se aplicó al paciente equivocado' })).status).toBe(201);
    expect((await ana.req('POST', `/psychometrics/${id.r1}/void`, { reason: 'Se aplicó al paciente equivocado' })).status).toBe(409);
    const r = (await ana.req('GET', `/patients/${id.p}/psychometrics`)).body.resultados.find((x: any) => x.id === id.r1);
    expect(r).toMatchObject({ status: 'ANULADA', anulada: { motivo: 'Se aplicó al paciente equivocado' } });
    await expect(owner((c) => c.query('DELETE FROM psychometric_results WHERE id = $1', [id.r2]))).rejects.toThrow(/no se borra/);
  });
});

describe('informes de evaluación', () => {
  it('borrador privado del autor; se firma con folio y huella; después no cambia', async () => {
    const d = await ana.req('POST', `/patients/${id.p}/reports`, { resultIds: [id.r2], content: { motivo: 'Valoración de síntomas afectivos' } });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    id.rep = d.body.id;
    expect((await perez.req('GET', `/patients/${id.p}/reports`)).body.informes).toHaveLength(0);
    expect((await perez.req('GET', `/reports/${id.rep}`)).status).toBe(404);
    expect((await luis.req('POST', `/patients/${id.p}/reports`, {})).status).toBe(404);
    const incompleto = await ana.req('POST', `/reports/${id.rep}/sign`);
    expect(incompleto.status).toBe(400);
    expect((await ana.req('PATCH', `/reports/${id.rep}`, { content: { motivo: 'Valoración de síntomas afectivos', resultados: 'MMPI-2 con elevación en D.',
      conclusiones: 'Sintomatología depresiva moderada.', recomendaciones: 'Psicoterapia semanal.' } })).status).toBe(200);
    const s = await ana.req('POST', `/reports/${id.rep}/sign`);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.body.folio).toBe(`EVA-${year}-00001`);
    const g = (await perez.req('GET', `/reports/${id.rep}`)).body;
    expect(g).toMatchObject({ status: 'FIRMADA', integra: true, editable: false, contenido: { conclusiones: 'Sintomatología depresiva moderada.' } });
    expect((await ana.req('PATCH', `/reports/${id.rep}`, { title: 'Otro título' })).status).toBe(409);
    expect((await ana.req('DELETE', `/reports/${id.rep}`)).status).toBe(409);
    const pdf = await t.director.raw('GET', `/reports/${id.rep}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await rec.req('GET', `/reports/${id.rep}/pdf`)).status).toBe(403);
  });
});

describe('cartas (D3)', () => {
  beforeAll(async () => {
    await owner(async (c) => {
      const { rows: [s] } = await c.query(`INSERT INTO service_types (clinic_id, name, discipline, duration_minutes)
        SELECT clinic_id, 'Seguimiento psicología', 'PSICOLOGIA', 60 FROM patients WHERE id = $1 RETURNING id`, [id.p]);
      for (const day of ['2026-01-12', '2026-02-09']) {
        await c.query(`INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality, status)
          SELECT clinic_id, $1, $2, $3, tstzrange($4::timestamptz, $4::timestamptz + interval '1 hour'), 'EN_LINEA', 'ASISTIO' FROM patients WHERE id = $1`,
        [id.p, id.ana, s.id, `${day} 10:00-06`]);
      }
    });
  });

  it('Recepción la solicita con datos administrativos; el firmante la recibe', async () => {
    expect((await luis.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_ASISTENCIA', signerId: id.luis })).status).toBe(404);
    expect((await ana.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_ASISTENCIA', signerId: id.perez })).status).toBe(403);
    expect((await rec.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_ASISTENCIA', signerId: id.luis })).status).toBe(400);
    const r = await rec.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_ASISTENCIA', signerId: id.ana, addressee: 'Recursos Humanos de Empresa S.A.' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    id.l1 = r.body.id;
    const g = (await ana.req('GET', `/letters/${id.l1}`)).body;
    expect(g).toMatchObject({ status: 'SOLICITADA', destinatario: 'Recursos Humanos de Empresa S.A.', acciones: { aprobar: true, entregar: false } });
    expect(g.cuerpo).toContain('Carla Ruiz Mena');
    expect(g.cuerpo).toContain('12 de enero de 2026');
    expect(g.cuerpo).toContain('9 de febrero de 2026');
    expect(g.cuerpo).not.toContain('{{');
    expect((await ana.req('GET', '/notifications')).body.some((n: any) => n.kind === 'LETTER_REQUESTED')).toBe(true);
    // Otros miembros del equipo no ven cartas ajenas
    expect((await perez.req('GET', `/letters/${id.l1}`)).status).toBe(404);
    expect((await perez.req('GET', '/letters')).body).toHaveLength(0);
  });

  it('solo el firmante aprueba; queda con folio, huella y verificación pública', async () => {
    expect((await rec.req('POST', `/letters/${id.l1}/approve`)).status).toBe(403);
    expect((await rec.req('POST', `/letters/${id.l1}/deliver`, { method: 'IMPRESA', deliveredTo: 'La paciente' })).status).toBe(409);
    expect((await ana.req('PATCH', `/letters/${id.l1}`, { body: 'Por medio de la presente hago constar que Carla Ruiz Mena asistió a sus sesiones.' })).status).toBe(200);
    const a = await ana.req('POST', `/letters/${id.l1}/approve`);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.folio).toBe(`CAR-${year}-00001`);
    expect((await ana.req('PATCH', `/letters/${id.l1}`, { title: 'Otro' })).status).toBe(409);
    await expect(owner((c) => c.query(`UPDATE letters SET addressee = 'Otro destinatario' WHERE id = $1`, [id.l1]))).rejects.toThrow(/no se modifica/);
    const g = (await rec.req('GET', `/letters/${id.l1}`)).body;
    expect(g).toMatchObject({ status: 'APROBADA', integra: true, acciones: { entregar: true, imprimir: true, cancelar: false } });
    expect((await rec.req('GET', '/notifications')).body.some((n: any) => n.kind === 'LETTER_APPROVED')).toBe(true);
    id.code = g.verificacion.split('/').at(-1);
    const v = await anon.req('GET', `/public/letters/${id.code}`);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ folio: `CAR-${year}-00001`, status: 'APROBADA', paciente: 'C.R.M.', cedula: '12345678', clinica: 'Clínica Zanshin' });
    expect(JSON.stringify(v.body)).not.toContain('Carla');
    expect((await anon.req('GET', '/public/letters/codigo-que-no-existe-0000')).status).toBe(404);
    const pdf = await rec.raw('GET', `/letters/${id.l1}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('Recepción registra la entrega; cancelar una aprobada es del firmante o Dirección', async () => {
    expect((await ana.req('POST', `/letters/${id.l1}/deliver`, { method: 'IMPRESA', deliveredTo: 'La paciente' })).status).toBe(403);
    expect((await rec.req('POST', `/letters/${id.l1}/deliver`, { method: 'CORREO', deliveredTo: 'rh@empresa.mx' })).status).toBe(201);
    expect((await rec.req('POST', `/letters/${id.l1}/deliver`, { method: 'CORREO', deliveredTo: 'rh@empresa.mx' })).status).toBe(409);
    expect((await rec.req('POST', `/letters/${id.l1}/cancel`, { reason: 'Se emitió con un error' })).status).toBe(403);
    expect((await t.director.req('POST', `/letters/${id.l1}/cancel`, { reason: 'Se emitió con un error' })).status).toBe(201);
    expect((await anon.req('GET', `/public/letters/${id.code}`)).body.status).toBe('CANCELADA');
    expect((await rec.raw('GET', `/letters/${id.l1}/pdf`)).statusCode).toBe(200);   // se reimprime con sello de cancelada
  });

  it('no se solicita una constancia que necesita sesiones si no hay asistencias registradas', async () => {
    const r = await rec.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_ASISTENCIA', signerId: id.perez });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/no tiene sesiones con asistencia registrada con Dr\. Juan Pérez/);
    expect((await rec.req('POST', `/patients/${id.p}/letters`, { kind: 'CARTA_ALTA', signerId: id.perez })).status).toBe(400);
  });

  it('carta de alta con datos faltantes no se aprueba; el firmante puede rechazar', async () => {
    const r = await rec.req('POST', `/patients/${id.p}/letters`, { kind: 'CARTA_ALTA', signerId: id.ana });
    expect(r.status).toBe(201);
    const ap = await ana.req('POST', `/letters/${r.body.id}/approve`);
    expect(ap.status).toBe(400);
    expect(ap.body.message).toMatch(/sin dato/);
    expect((await ana.req('POST', `/letters/${r.body.id}/reject`, { reason: 'La paciente sigue en tratamiento' })).status).toBe(201);
    expect((await rec.req('GET', `/letters/${r.body.id}`)).body).toMatchObject({ status: 'RECHAZADA', motivoRechazo: 'La paciente sigue en tratamiento' });
    // El propio profesional pide su carta y la cancela antes de aprobarla
    const own = await perez.req('POST', `/patients/${id.p}/letters`, { kind: 'CONSTANCIA_TRATAMIENTO', signerId: id.perez });
    expect(own.status).toBe(201);
    expect((await rec.req('POST', `/letters/${own.body.id}/cancel`, { reason: 'Ya no se necesita' })).status).toBe(403);
    expect((await perez.req('POST', `/letters/${own.body.id}/cancel`, { reason: 'Ya no se necesita' })).status).toBe(201);
  });

  it('plantillas: las edita Dirección', async () => {
    const tpls = (await rec.req('GET', '/letter-templates')).body;
    expect(tpls.map((x: any) => x.kind)).toEqual(['CONSTANCIA_ASISTENCIA', 'CONSTANCIA_TRATAMIENTO', 'CARTA_ALTA', 'OTRA']);
    expect((await rec.req('PUT', '/letter-templates/OTRA', { title: 'Carta', body: 'Texto de la carta {{paciente}}' })).status).toBe(403);
    expect((await t.director.req('PUT', '/letter-templates/OTRA', { title: 'Carta libre', body: 'Texto de la carta para {{paciente}}.' })).status).toBe(200);
    expect((await t.director.req('PUT', '/letter-templates/NADA', { title: 'Carta', body: 'Texto de la carta' })).status).toBe(400);
  });
});

describe('consentimientos (D6)', () => {
  it('un menor no firma: firma un tutor autorizado', async () => {
    const l = (await rec.req('GET', `/patients/${id.minor}/consents`)).body;
    expect(l.menor).toBe(true);
    expect(l.tutores.map((g: any) => g.nombre)).toEqual(['Laura Mena']);   // el padre no firma consentimientos
    expect(l.pendientes).toEqual(['TRATAMIENTO_PSICOLOGICO', 'AVISO_PRIVACIDAD']);
    expect((await rec.req('POST', `/patients/${id.minor}/consents/preview`, { kind: 'TRATAMIENTO_PSICOLOGICO', signerKind: 'PACIENTE' })).status).toBe(400);
    id.madre = l.tutores[0].id;
    const pv = await rec.req('POST', `/patients/${id.minor}/consents/preview`, { kind: 'TRATAMIENTO_PSICOLOGICO', signerKind: 'TUTOR', guardianId: id.madre });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.texto).toContain('Yo, Laura Mena, en mi calidad de madre y representante legal de Tomás Ruiz');
    id.tpl = pv.body.templateId;
    const bad = await rec.req('POST', `/patients/${id.minor}/consents`, { kind: 'TRATAMIENTO_PSICOLOGICO', templateId: id.tpl, signerKind: 'TUTOR',
      guardianId: id.madre, signature: Buffer.from('no es una imagen'.repeat(20)).toString('base64') });
    expect(bad.status).toBe(400);
    const s = await rec.req('POST', `/patients/${id.minor}/consents`, { kind: 'TRATAMIENTO_PSICOLOGICO', templateId: id.tpl, signerKind: 'TUTOR',
      guardianId: id.madre, signature: firma });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    id.c1 = s.body.id;
    const after = (await ana.req('GET', `/patients/${id.minor}/consents`)).body;
    expect(after.pendientes).toEqual(['AVISO_PRIVACIDAD']);
    expect(after.consentimientos[0]).toMatchObject({ firmante: 'Laura Mena', firmaComo: 'Madre', status: 'VIGENTE', recabadoPor: 'Recepción' });
    const raw = await owner((c) => c.query('SELECT signature_enc FROM consents WHERE id = $1', [id.c1]).then((x) => x.rows[0]));
    expect(raw.signature_enc.subarray(0, 8).equals(signaturePng().subarray(0, 8))).toBe(false);   // cifrada
    // La base de datos también lo impide
    await expect(owner((c) => c.query(`UPDATE consents SET signer_name = 'Otra persona' WHERE id = $1`, [id.c1]))).rejects.toThrow(/no se modifica/);
  });

  it('un clínico fuera del equipo no recaba; el PDF lleva la firma; Recepción revoca', async () => {
    expect((await perez.req('POST', `/patients/${id.minor}/consents/preview`, { kind: 'AVISO_PRIVACIDAD', signerKind: 'TUTOR', guardianId: id.madre })).status).toBe(404);
    const pdf = await ana.raw('GET', `/consents/${id.c1}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.rawPayload.length).toBeGreaterThan(3000);
    expect((await ana.req('POST', `/consents/${id.c1}/revoke`, { reason: 'La madre lo retiró' })).status).toBe(403);
    expect((await rec.req('POST', `/consents/${id.c1}/revoke`, { reason: 'La madre lo retiró por escrito' })).status).toBe(201);
    expect((await rec.req('POST', `/consents/${id.c1}/revoke`, { reason: 'La madre lo retiró por escrito' })).status).toBe(409);
    expect((await rec.req('GET', `/patients/${id.minor}/consents`)).body.pendientes).toContain('TRATAMIENTO_PSICOLOGICO');
  });

  it('el texto es versionado: si cambia mientras se firma, hay que volver a mostrarlo', async () => {
    const pv = (await ana.req('POST', `/patients/${id.p}/consents/preview`, { kind: 'AVISO_PRIVACIDAD', signerKind: 'PACIENTE' })).body;
    expect(pv.texto).toContain('Salud Mental Zanshin S.C. (Clínica Zanshin), con domicilio en Av. Reforma 100, CDMX');
    expect(pv.texto).toContain('Yo, Carla Ruiz Mena, en mi calidad de paciente');
    expect((await rec.req('POST', '/consent-templates/AVISO_PRIVACIDAD', { title: 'Aviso', body: 'Texto nuevo del aviso de privacidad {{paciente}}' })).status).toBe(403);
    const nv = await t.director.req('POST', '/consent-templates/AVISO_PRIVACIDAD', { title: 'Aviso de privacidad integral',
      body: 'Yo, {{firmante}}, {{en_calidad}}, acepto el aviso de privacidad de {{clinica}} (versión 2).' });
    expect(nv.status, JSON.stringify(nv.body)).toBe(201);
    expect(nv.body.version).toBe(2);
    const stale = await ana.req('POST', `/patients/${id.p}/consents`, { kind: 'AVISO_PRIVACIDAD', templateId: pv.templateId, signerKind: 'PACIENTE', signature: firma });
    expect(stale.status).toBe(409);
    const ok = await ana.req('POST', `/patients/${id.p}/consents`, { kind: 'AVISO_PRIVACIDAD', templateId: nv.body.id, signerKind: 'PACIENTE', signature: firma });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const all = (await t.director.req('GET', '/consent-templates?todas=1')).body.filter((x: any) => x.kind === 'AVISO_PRIVACIDAD');
    expect(all.map((x: any) => [x.version, x.active, x.firmas])).toEqual([[2, true, 1], [1, false, 0]]);
    const tl = (await t.director.req('GET', '/audit?entityType=consent')).body;
    expect(JSON.stringify(tl)).toContain('CONSENT_SIGNED');
  });
});

describe('entrevistas iniciales', () => {
  it('cada disciplina redacta la suya, con su plantilla', async () => {
    expect((await perez.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'ENTREVISTA_PSICOLOGICA', content: {} })).status).toBe(403);
    expect((await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'ENTREVISTA_PSIQUIATRICA', content: {} })).status).toBe(403);
    const bad = await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'ENTREVISTA_PSICOLOGICA', content: { temas: 'x' } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/plantilla/);
    const r = await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'ENTREVISTA_PSICOLOGICA',
      content: { motivo: 'Ansiedad que le impide ir a la universidad', evitacion: 'Evita clases y reuniones; mucha fusión con «voy a fallar»',
        valores: 'Terminar la carrera, cuidar a su hermana', plan: 'ACT, 12 sesiones; AAQ-II y CFQ como línea base' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const g = (await ana.req('GET', `/notes/${r.body.id}`)).body;
    expect(g.tipo).toBe('ENTREVISTA_PSICOLOGICA');
    expect(Object.keys(g.contenido)).toContain('analisis_funcional');
    expect(g.contenido.valores).toBe('Terminar la carrera, cuidar a su hermana');
    expect((await ana.req('POST', `/notes/${r.body.id}/sign`)).status).toBe(201);
    expect((await ana.req('GET', `/notes/${r.body.id}`)).body).toMatchObject({ status: 'FIRMADA', integra: true });

    const q = await perez.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'ENTREVISTA_PSIQUIATRICA',
      content: { motivo: 'Insomnio y ánimo bajo', exploracion_fisica: 'TA 110/70, FC 72, IMC 23', plan: 'Sertralina 50 mg; BH, QS, TSH' } });
    expect(q.status, JSON.stringify(q.body)).toBe(201);
    // Cambiar a una nota de sesión exige el contenido de la nueva plantilla
    expect((await perez.req('PATCH', `/notes/${q.body.id}`, { kind: 'SEGUIMIENTO' })).status).toBe(400);
    expect((await perez.req('PATCH', `/notes/${q.body.id}`, { kind: 'SEGUIMIENTO', content: { temas: 'Seguimiento' } })).status).toBe(200);
  });

  it('las pruebas de tercera generación se califican en el servidor', async () => {
    const r = await ana.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'SCSSF', administeredOn: today(),
      answers: [1, 5, 5, 1, 5, 5, 5, 1, 1, 5, 1, 1] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ puntaje: 5, severidad: 'Autocompasión alta' });
    const d = await ana.req('POST', `/patients/${id.p}/psychometrics`, { mode: 'CALIFICADA', instrument: 'DASS21', administeredOn: today(),
      answers: Array(21).fill(1) });
    expect(d.body).toMatchObject({ puntaje: null, severidad: 'D: Moderada · A: Moderada · E: Normal' });
    const list = (await perez.req('GET', `/patients/${id.p}/psychometrics`)).body.resultados;
    const dass = list.find((x: any) => x.id === d.body.id);
    expect(dass).toMatchObject({ tono: 'amber' });
    expect(dass.subescalas).toEqual([{ name: 'Depresión', score: '14', severity: 'Moderada' },
      { name: 'Ansiedad', score: '14', severity: 'Moderada' }, { name: 'Estrés', score: '14', severity: 'Normal' }]);
    expect(list.find((x: any) => x.id === r.body.id)).toMatchObject({ puntaje: 5, minimo: 1, maximo: 5, tono: 'green' });
  });
});
