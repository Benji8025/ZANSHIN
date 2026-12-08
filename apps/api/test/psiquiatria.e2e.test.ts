// Fase 3: recetas con folio y verificación pública, medicamentos activos y estudios médicos.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, perez: Client, soto: Client, anon: Client;
const id: Record<string, string> = {};
const year = new Date().getFullYear();
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const sertralina = { genericName: 'Sertralina', brandName: 'Altruline', presentation: 'Tabletas de 50 mg', dose: '1 tableta',
  frequency: 'cada 24 horas por la mañana', duration: '30 días', quantity: '1 caja con 30 tabletas' };
const clonazepam = { genericName: 'Clonazepam', presentation: 'Tabletas de 2 mg', dose: '1/4 de tableta', frequency: 'cada 24 horas por la noche',
  duration: '15 días', quantity: '1 caja con 30 tabletas', controlled: 'PSICOTROPICO_II_III', instructions: 'No conducir ni consumir alcohol' };
const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

beforeAll(async () => {
  t = await startTestApp('clinica_psiquiatria_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López' } }));
  ({ id: id.perez, client: perez } = await t.createUser({ email: 'perez@c.mx', fullName: 'Juan Pérez', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dr. Juan Pérez', professionalLicense: '7654321',
      specialty: 'Psiquiatría', specialtyLicense: '1122334', institution: 'UNAM' } }));
  ({ id: id.soto, client: soto } = await t.createUser({ email: 'soto@c.mx', fullName: 'Marta Soto', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dra. Marta Soto' } }));   // sin cédula
  anon = new Client(t.app);
  const p = await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', secondLastName: 'Mena', birthDate: '1990-03-15', sex: 'F',
    assignTo: [id.ana, id.perez] });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  id.p = p.body.id;
  id.aPerez = p.body.equipo_tratante.find((e: any) => e.profesionalId === id.perez).id;
  id.p2 = (await rec.req('POST', '/patients', { firstName: 'Dos', lastName: 'Paciente', assignTo: [id.soto] })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('datos de la clínica', () => {
  it('Dirección los captura; los demás solo los leen', async () => {
    const r = await t.director.req('PUT', '/clinic', { name: 'Clínica Zanshin', legalName: 'Salud Mental Zanshin S.C.', rfc: 'smz200101ab1',
      address: 'Av. Reforma 100, Col. Centro, CDMX', phone: '55 1234 5678', email: '' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ rfc: 'SMZ200101AB1', email: null });
    expect((await rec.req('PUT', '/clinic', { name: 'Otra' })).status).toBe(403);
    expect((await t.director.req('PUT', '/clinic', { name: 'Clínica', rfc: 'NO-VALIDO' })).status).toBe(400);
    expect((await ana.req('GET', '/clinic')).body.address).toContain('Reforma');
  });
});

describe('recetas', () => {
  it('solo psiquiatría del equipo tratante, con cédula registrada', async () => {
    const body = { items: [sertralina] };
    expect((await ana.req('POST', `/patients/${id.p}/prescriptions`, body)).status).toBe(403);
    expect((await t.director.req('POST', `/patients/${id.p}/prescriptions`, body)).status).toBe(403);
    expect((await rec.req('GET', `/patients/${id.p}/prescriptions`)).status).toBe(403);
    expect((await ana.req('GET', `/patients/${id.p}/prescriptions`)).status).toBe(403);
    expect((await soto.req('POST', `/patients/${id.p}/prescriptions`, body)).status).toBe(404);   // ajena: ni sabe que existe
    const sinCedula = await soto.req('POST', `/patients/${id.p2}/prescriptions`, body);
    expect(sinCedula.status).toBe(400);
    expect(sinCedula.body.message).toMatch(/cédula profesional/);
    expect((await perez.req('POST', `/patients/${id.p}/prescriptions`, { items: [] })).status).toBe(400);
  });

  it('emite con folio consecutivo, cifrada y con huella; alimenta medicamentos activos', async () => {
    const r = await perez.req('POST', `/patients/${id.p}/prescriptions`, {
      items: [sertralina, clonazepam], diagnosis: 'F32.1 Episodio depresivo moderado', weightKg: 62, bloodPressure: '110/70',
      allergies: 'Penicilina', generalInstructions: 'Cita de control en 4 semanas' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.folio).toBe(`RX-${year}-00001`);
    id.rx1 = r.body.id;
    const g = (await perez.req('GET', `/prescriptions/${id.rx1}`)).body;
    expect(g).toMatchObject({ folio: `RX-${year}-00001`, status: 'EMITIDA', integra: true, controlada: true, puedeCancelar: true,
      receta: { patient: { name: 'Carla Ruiz Mena', sex: 'Femenino' }, prescriber: { license: '7654321', specialtyLicense: '1122334' },
        clinic: { name: 'Clínica Zanshin' } } });
    expect(g.receta.patient.age).toMatch(/años$/);
    id.code = g.verificacion.split('/').at(-1);
    const raw = await owner((c) => c.query('SELECT snapshot_enc, patient_initials FROM prescriptions WHERE id = $1', [id.rx1]).then((x) => x.rows[0]));
    expect(raw.snapshot_enc).not.toContain('Sertralina');
    expect(raw.patient_initials).toBe('C.R.M.');
    // La psicóloga ve los medicamentos (D5), pero no la receta ni su folio
    const meds = (await ana.req('GET', `/patients/${id.p}/medications`)).body;
    expect(meds.puedeEditar).toBe(false);
    expect(meds.medicamentos.map((m: any) => [m.generic_name, m.status, m.source, m.receta_folio])).toEqual(
      expect.arrayContaining([['Sertralina', 'ACTIVO', 'RECETA', null], ['Clonazepam', 'ACTIVO', 'RECETA', null]]));
    expect((await perez.req('GET', `/patients/${id.p}/medications`)).body.medicamentos[0].receta_folio).toBe(`RX-${year}-00001`);
    expect((await rec.req('GET', `/patients/${id.p}/medications`)).status).toBe(403);
  });

  it('PDF con QR y verificación pública sin datos del paciente', async () => {
    const pdf = await perez.raw('GET', `/prescriptions/${id.rx1}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(`receta-RX-${year}-00001.pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    // Reimprimir da el mismo documento
    expect((await t.director.raw('GET', `/prescriptions/${id.rx1}/pdf`)).rawPayload.equals(pdf.rawPayload)).toBe(true);
    expect((await ana.raw('GET', `/prescriptions/${id.rx1}/pdf`)).statusCode).toBe(403);

    const v = await anon.req('GET', `/public/prescriptions/${id.code}`);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ folio: `RX-${year}-00001`, status: 'EMITIDA', medico: 'Dr. Juan Pérez', cedula: '7654321',
      paciente: 'C.R.M.', clinica: 'Clínica Zanshin', controlada: true });
    expect(JSON.stringify(v.body)).not.toMatch(/Carla|Sertralina|F32/);
    expect((await anon.req('GET', '/public/prescriptions/aaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await anon.req('GET', '/public/prescriptions/x')).status).toBe(400);
    expect((await anon.req('GET', `/prescriptions/${id.rx1}`)).status).toBe(401);
  });

  it('una receta nueva del mismo fármaco sustituye el esquema anterior', async () => {
    const r = await perez.req('POST', `/patients/${id.p}/prescriptions`, { items: [{ ...sertralina, presentation: 'Tabletas de 100 mg' }] });
    expect(r.status).toBe(201);
    expect(r.body.folio).toBe(`RX-${year}-00002`);
    id.rx2 = r.body.id;
    const meds = (await perez.req('GET', `/patients/${id.p}/medications`)).body.medicamentos;
    const sert = meds.filter((m: any) => m.generic_name === 'Sertralina');
    expect(sert.map((m: any) => [m.presentation, m.status])).toEqual([['Tabletas de 100 mg', 'ACTIVO'], ['Tabletas de 50 mg', 'TERMINADO']]);
    expect(sert[1].status_reason).toBe(`Sustituido por la receta RX-${year}-00002`);
  });

  it('se cancela con motivo, conserva el folio y la verificación lo muestra', async () => {
    expect((await perez.req('POST', `/prescriptions/${id.rx2}/cancel`, { reason: 'x' })).status).toBe(400);
    const c = await t.director.req('POST', `/prescriptions/${id.rx2}/cancel`, { reason: 'Dosis equivocada' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body.medicamentosPorRevisar).toBe(1);   // Dirección no cambia medicamentos: queda para el psiquiatra
    const pending = (await perez.req('GET', `/patients/${id.p}/medications`)).body.medicamentos.find((m: any) => m.status === 'ACTIVO' && m.generic_name === 'Sertralina');
    expect(pending.receta_status).toBe('CANCELADA');
    expect((await perez.req('POST', `/prescriptions/${id.rx2}/cancel`, { reason: 'Otra vez' })).status).toBe(409);
    const notice = (await perez.req('GET', '/notifications')).body.find((n: any) => n.kind === 'PRESCRIPTION_CANCELLED');
    expect(notice).toMatchObject({ title: `Dirección canceló tu receta RX-${year}-00002` });
    const list = (await perez.req('GET', `/patients/${id.p}/prescriptions`)).body;
    expect(list.recetas.map((r: any) => [r.folio, r.status])).toEqual([[`RX-${year}-00002`, 'CANCELADA'], [`RX-${year}-00001`, 'EMITIDA']]);
    expect(list.recetas[0].cancelada).toMatchObject({ motivo: 'Dosis equivocada', por: 'Dirección' });
    expect((await perez.raw('GET', `/prescriptions/${id.rx2}/pdf`)).statusCode).toBe(200);
    // El psiquiatra cancela la suya: sus medicamentos activos se suspenden solos
    const own = await perez.req('POST', `/prescriptions/${id.rx1}/cancel`, { reason: 'Paciente refiere alergia' });
    expect(own.body.medicamentosPorRevisar).toBe(0);
    const meds = (await perez.req('GET', `/patients/${id.p}/medications`)).body.medicamentos;
    expect(meds.find((m: any) => m.generic_name === 'Clonazepam')).toMatchObject({ status: 'SUSPENDIDO' });
    const v = (await anon.req('GET', `/public/prescriptions/${id.code}`)).body;
    expect(v.status).toBe('CANCELADA');
  });

  it('ni siquiera el dueño de la base puede alterar una receta emitida', async () => {
    await expect(owner((c) => c.query(`UPDATE prescriptions SET prescriber_license = '0000000' WHERE id = $1`, [id.rx1]))).rejects.toThrow(/no se modifica/);
  });
});

describe('medicamentos activos', () => {
  it('psiquiatría registra externos y los suspende; el esquema no se edita', async () => {
    const body = { genericName: 'Levotiroxina', dose: '50 mcg', frequency: 'cada 24 horas', externalPrescriber: 'Endocrinología externa' };
    expect((await ana.req('POST', `/patients/${id.p}/medications`, body)).status).toBe(403);
    const r = await perez.req('POST', `/patients/${id.p}/medications`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await perez.req('POST', `/patients/${id.p}/medications`, body)).status).toBe(409);
    expect((await perez.req('POST', `/medications/${r.body.id}/end`, { status: 'SUSPENDIDO', reason: 'Lo suspendió su endocrinólogo' })).status).toBe(201);
    expect((await perez.req('POST', `/medications/${r.body.id}/end`, { status: 'TERMINADO' })).status).toBe(409);
    expect((await soto.req('POST', `/patients/${id.p}/medications`, body)).status).toBe(404);
  });
});

describe('estudios', () => {
  it('psiquiatría solicita con folio y PDF; el equipo los ve', async () => {
    expect((await ana.req('POST', `/patients/${id.p}/studies`, { kind: 'LABORATORIO', name: 'Biometría hemática' })).status).toBe(403);
    const r = await perez.req('POST', `/patients/${id.p}/studies`, { kind: 'LABORATORIO', name: 'Biometría hemática, química sanguínea, perfil tiroideo',
      indication: 'Basal antes de iniciar tratamiento', fasting: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.folio).toBe(`EST-${year}-00001`);
    id.s1 = r.body.id;
    const pdf = await ana.raw('GET', `/studies/${id.s1}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const list = (await ana.req('GET', `/patients/${id.p}/studies`)).body;
    expect(list).toMatchObject({ puedeSolicitar: false, puedeRegistrarResultado: true });
    expect(list.estudios[0]).toMatchObject({ folio: `EST-${year}-00001`, ayuno: true, status: 'SOLICITADO', puedeCancelar: false });
    expect((await rec.req('GET', `/patients/${id.p}/studies`)).status).toBe(403);
  });

  it('cualquiera del equipo registra el resultado y adjunta archivos cifrados', async () => {
    expect((await ana.req('POST', `/studies/${id.s1}/result`, { resultDate: '2999-01-01', summary: 'x' })).status).toBe(400);
    const r = await ana.req('POST', `/studies/${id.s1}/result`, { resultDate: today(), summary: 'TSH 2.1, BH sin alteraciones' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await ana.req('POST', `/studies/${id.s1}/result`, { resultDate: today(), summary: 'Otra' })).status).toBe(409);
    expect((await perez.req('GET', '/notifications')).body.find((n: any) => n.kind === 'STUDY_RESULT')?.title).toBe(`Hay resultado del estudio EST-${year}-00001`);

    const up = await ana.req('POST', `/studies/${id.s1}/files`, { filename: 'Resultados ñandú.pdf', mimeType: 'application/pdf', dataBase64: pdfBytes.toString('base64') });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    // El tipo declarado debe coincidir con el contenido
    expect((await ana.req('POST', `/studies/${id.s1}/files`, { filename: 'x.png', mimeType: 'image/png', dataBase64: pdfBytes.toString('base64') })).status).toBe(400);
    // Archivos de varios MB pasan (límite propio de esta ruta)
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3 * 1024 * 1024, 7)]);
    expect((await ana.req('POST', `/studies/${id.s1}/files`, { filename: 'placa.png', mimeType: 'image/png', dataBase64: png.toString('base64') })).status).toBe(201);
    // Y las demás rutas conservan el límite pequeño
    expect((await ana.req('PUT', `/patients/${id.p}/clinical`, { data: { motivoConsulta: 'x'.repeat(2_000_000) }, riskLevel: 'BAJO', version: 0 })).status).toBe(413);

    const est = (await perez.req('GET', `/patients/${id.p}/studies`)).body.estudios[0];
    expect(est).toMatchObject({ status: 'CON_RESULTADO', resultado: { fecha: today(), resumen: 'TSH 2.1, BH sin alteraciones', por: 'Psic. Ana López' } });
    expect(est.archivos.map((f: any) => f.filename)).toEqual(['Resultados ñandú.pdf', 'placa.png']);
    const dl = await perez.raw('GET', `/study-files/${up.body.id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.rawPayload.equals(pdfBytes)).toBe(true);
    expect(dl.headers['content-disposition']).toContain("filename*=UTF-8''Resultados%20%C3%B1and%C3%BA.pdf");
    const stored = await owner((c) => c.query('SELECT content_enc FROM study_files WHERE id = $1', [up.body.id]).then((x) => x.rows[0].content_enc as Buffer));
    expect(stored.includes(Buffer.from('%PDF'))).toBe(false);
    expect((await rec.raw('GET', `/study-files/${up.body.id}`)).statusCode).toBe(403);
  });

  it('cancela solo quien lo solicitó o Dirección, y nunca uno con resultado', async () => {
    expect((await perez.req('POST', `/studies/${id.s1}/cancel`, { reason: 'Ya no se necesita' })).status).toBe(409);
    const s2 = (await perez.req('POST', `/patients/${id.p}/studies`, { kind: 'GABINETE', name: 'Electrocardiograma' })).body.id;
    expect((await ana.req('POST', `/studies/${s2}/cancel`, { reason: 'Ya no se necesita' })).status).toBe(403);
    expect((await perez.req('POST', `/studies/${s2}/cancel`, { reason: 'Ya no se necesita' })).status).toBe(201);
    expect((await ana.req('POST', `/studies/${s2}/result`, { resultDate: today(), summary: 'Normal' })).status).toBe(409);
  });
});

describe('D11: tras el alta en psiquiatría', () => {
  it('conserva la lectura, pero ya no receta ni solicita', async () => {
    expect((await perez.req('POST', `/assignments/${id.aPerez}/status`, { status: 'ALTA', reason: 'Alta por mejoría' })).status).toBe(201);
    expect((await perez.req('GET', `/patients/${id.p}/prescriptions`)).body.puedeEmitir).toBe(false);
    expect((await perez.raw('GET', `/prescriptions/${id.rx1}/pdf`)).statusCode).toBe(200);
    const r = await perez.req('POST', `/patients/${id.p}/prescriptions`, { items: [sertralina] });
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/solo lectura/);
    expect((await perez.req('POST', `/patients/${id.p}/studies`, { kind: 'OTRO', name: 'Valoración' })).status).toBe(403);
  });
});
