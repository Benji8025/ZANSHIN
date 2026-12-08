/**
 * Fase 1 de punta a punta: pacientes, tutores, status, equipo tratante,
 * horarios, citas, disponibilidad y recordatorios, con las vistas por rol.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, luis: Client, perez: Client;
const id: Record<string, string> = {};

/** Próximo lunes (al menos 7 días adelante) como fecha local de la Ciudad de México. */
const monday = (() => {
  const d = new Date(Date.now() - 6 * 3600_000);
  d.setUTCDate(d.getUTCDate() + 7 + ((8 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
})();
const tuesday = new Date(new Date(`${monday}T12:00:00Z`).getTime() + 86400_000).toISOString().slice(0, 10);
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00-06:00`;

beforeAll(async () => {
  t = await startTestApp('clinica_agenda_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@clinica.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@clinica.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '111' } }));
  ({ id: id.luis, client: luis } = await t.createUser({ email: 'luis@clinica.mx', fullName: 'Luis Gómez', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Luis Gómez' } }));
  ({ id: id.perez, client: perez } = await t.createUser({ email: 'perez@clinica.mx', fullName: 'Juan Pérez', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dr. Juan Pérez', professionalLicense: '222' } }));
});
afterAll(() => t?.stop());

describe('catálogos y horarios', () => {
  it('Dirección configura consultorios y servicios; Recepción no', async () => {
    const room = await t.director.req('POST', '/rooms', { name: 'Consultorio 1' });
    expect(room.status).toBe(201);
    id.room = room.body.id;
    expect((await rec.req('POST', '/rooms', { name: 'Consultorio 2' })).status).toBe(403);
    id.svcPsi = (await t.director.req('POST', '/service-types',
      { name: 'Sesión psicología', discipline: 'PSICOLOGIA', durationMinutes: 50 })).body.id;
    id.svcPsq = (await t.director.req('POST', '/service-types',
      { name: 'Consulta psiquiatría', discipline: 'PSIQUIATRIA', durationMinutes: 30 })).body.id;
    expect((await ana.req('GET', '/service-types')).body).toHaveLength(2);
  });

  it('Recepción define horarios; cada profesional solo el suyo', async () => {
    const week = { slots: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startTime: '09:00', endTime: '14:00', roomId: id.room })) };
    expect((await rec.req('PUT', `/schedules/${id.ana}`, week)).status).toBe(200);
    expect((await perez.req('PUT', `/schedules/${id.perez}`,
      { slots: [{ weekday: 1, startTime: '16:00', endTime: '20:00', modality: 'EN_LINEA' }] })).status).toBe(200);
    expect((await ana.req('PUT', `/schedules/${id.luis}`, week)).status).toBe(403);
    const overlapping = { slots: [{ weekday: 1, startTime: '09:00', endTime: '12:00' }, { weekday: 1, startTime: '11:00', endTime: '13:00' }] };
    expect((await rec.req('PUT', `/schedules/${id.luis}`, overlapping)).status).toBe(400);
    expect((await luis.req('GET', `/schedules?professionalId=${id.ana}`)).body).toHaveLength(5);
  });
});

describe('pacientes y tutores', () => {
  it('Recepción registra a una adulta y la asigna a Ana', async () => {
    const r = await rec.req('POST', '/patients', {
      firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-04-02', phone: '55 1234 5678',
      curp: 'RUXC900402MDFZZR09', assignTo: [id.ana] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.es_menor).toBe(false);
    expect(r.body.curp).toBe('RUXC900402MDFZZR09');
    expect(r.body.equipo_tratante[0]).toMatchObject({ profesional: 'Psic. Ana López', disciplina: 'PSICOLOGIA' });
    id.carla = r.body.id;
  });

  it('la CURP se busca por índice ciego y no se duplica', async () => {
    const found = await rec.req('GET', '/patients?q=RUXC900402MDFZZR09');
    expect(found.body.items.map((p: any) => p.id)).toEqual([id.carla]);
    const dup = await rec.req('POST', '/patients', { firstName: 'Otra', lastName: 'X', curp: 'RUXC900402MDFZZR09' });
    expect(dup.status).toBe(409);
  });

  it('un menor requiere tutor', async () => {
    const minor = { firstName: 'Diego', lastName: 'Soto', birthDate: '2014-06-01' };
    expect((await rec.req('POST', '/patients', minor)).status).toBe(400);
    const r = await rec.req('POST', '/patients', { ...minor,
      guardians: [{ fullName: 'María Soto', relationship: 'madre', phone: '5587654321' }] });
    expect(r.status).toBe(201);
    expect(r.body.es_menor).toBe(true);
    id.diego = r.body.id;
    id.mariaSoto = r.body.tutores[0].id;
    expect((await rec.req('DELETE', `/guardians/${id.mariaSoto}`)).status).toBe(400);
  });

  it('cada clínico solo ve a sus pacientes; Recepción ve a todos', async () => {
    expect((await rec.req('GET', '/patients')).body.total).toBe(2);
    expect((await ana.req('GET', '/patients')).body.items.map((p: any) => p.first_name)).toEqual(['Carla']);
    expect((await luis.req('GET', '/patients')).body.total).toBe(0);
    expect((await luis.req('GET', `/patients/${id.carla}`)).status).toBe(404);
  });

  it('el clínico cambia el status pero no los datos administrativos', async () => {
    expect((await ana.req('PATCH', `/patients/${id.carla}`, { phone: '5500000000' })).status).toBe(403);
    const r = await ana.req('POST', `/patients/${id.carla}/status`, { status: 'EN_PAUSA', reason: 'Viaje de trabajo' });
    expect(r.status).toBe(201);
    expect(r.body.global_status).toBe('EN_PAUSA');
    await rec.req('POST', `/patients/${id.carla}/status`, { status: 'PENDIENTE_PRIMERA_VEZ', reason: 'Regresa' });
    const hist = (await ana.req('GET', `/patients/${id.carla}/status-history`)).body;
    expect(hist.map((h: any) => h.to_status)).toContain('EN_PAUSA');
  });
});

describe('citas', () => {
  it('Recepción agenda; se rechazan empalmes y horarios fuera de jornada', async () => {
    const base = { professionalId: id.ana, serviceTypeId: id.svcPsi, modality: 'PRESENCIAL', roomId: id.room };
    const ok = await rec.req('POST', '/appointments', { ...base, patientId: id.carla, start: at(monday, '10:00') });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(new Date(ok.body.end).getTime() - new Date(ok.body.start).getTime()).toBe(50 * 60_000);
    id.apCarla = ok.body.id;

    const clash = await rec.req('POST', '/appointments', { ...base, patientId: id.diego, start: at(monday, '10:30') });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/profesional ya tiene una cita/);

    const late = await rec.req('POST', '/appointments', { ...base, patientId: id.carla, start: at(tuesday, '18:00') });
    expect(late.body.code).toBe('FUERA_DE_HORARIO');
    const forced = await rec.req('POST', '/appointments', { ...base, modality: 'EN_LINEA', roomId: null,
      patientId: id.carla, start: at(tuesday, '18:00'), allowOutsideSchedule: true });
    expect(forced.status).toBe(201);
  });

  it('el servicio debe coincidir con la disciplina del profesional', async () => {
    const r = await rec.req('POST', '/appointments', { patientId: id.carla, professionalId: id.perez,
      serviceTypeId: id.svcPsi, start: at(monday, '17:00'), modality: 'EN_LINEA' });
    expect(r.status).toBe(400);
  });

  it('al agendar con un profesional nuevo, Recepción lo asigna al equipo tratante', async () => {
    const r = await rec.req('POST', '/appointments', { patientId: id.diego, professionalId: id.perez,
      serviceTypeId: id.svcPsq, start: at(monday, '17:00'), modality: 'EN_LINEA' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    id.apDiego = r.body.id;
    expect((await perez.req('GET', '/patients')).body.items.map((p: any) => p.first_name)).toEqual(['Diego']);
  });

  it('cada profesional ve solo su agenda y agenda solo a sus pacientes', async () => {
    const range = `from=${encodeURIComponent(at(monday, '00:00'))}&to=${encodeURIComponent(at(tuesday, '23:59'))}`;
    const anaAgenda = (await ana.req('GET', `/appointments?${range}`)).body;
    expect(anaAgenda.length).toBe(2);
    expect(anaAgenda.every((a: any) => a.professional_id === id.ana)).toBe(true);
    const peek = (await ana.req('GET', `/appointments?${range}&professionalId=${id.perez}`)).body;
    expect(peek).toEqual([]);
    expect((await rec.req('GET', `/appointments?${range}`)).body.length).toBe(3);

    const notMine = await ana.req('POST', '/appointments', { patientId: id.diego, professionalId: id.ana,
      serviceTypeId: id.svcPsi, start: at(tuesday, '09:00'), modality: 'PRESENCIAL', roomId: id.room });
    expect(notMine.status).toBe(403);
    const forOther = await ana.req('POST', '/appointments', { patientId: id.carla, professionalId: id.luis,
      serviceTypeId: id.svcPsi, start: at(tuesday, '09:00'), modality: 'EN_LINEA' });
    expect(forOther.status).toBe(403);
    expect((await perez.req('GET', `/appointments/${id.apCarla}`)).status).toBe(404);
  });

  it('la disponibilidad descuenta citas ocupadas', async () => {
    const slots = (await rec.req('GET', `/availability?professionalId=${id.ana}&date=${monday}&serviceTypeId=${id.svcPsi}`)).body;
    const times = slots.map((s: any) => new Date(s.start).toISOString());
    expect(times).toContain(new Date(at(monday, '09:00')).toISOString());
    expect(times).not.toContain(new Date(at(monday, '10:00')).toISOString());   // ocupada
    expect(times).toContain(new Date(at(monday, '11:00')).toISOString());
    // Bloques de 60 min en hora en punto, aunque el servicio dure 50
    expect(slots.every((s: any) => new Date(s.start).getUTCMinutes() === 0)).toBe(true);
    expect((await ana.req('GET', `/availability?professionalId=${id.luis}&date=${monday}&serviceTypeId=${id.svcPsi}`)).status).toBe(403);
  });

  it('reprogramar mueve la cita y queda en el historial', async () => {
    const r = await rec.req('PATCH', `/appointments/${id.apCarla}`, { start: at(monday, '11:00') });
    expect(r.status).toBe(200);
    expect(new Date(r.body.start).toISOString()).toBe(new Date(at(monday, '11:00')).toISOString());
    const h = (await ana.req('GET', `/appointments/${id.apCarla}/history`)).body;
    expect(h.at(-1).reason).toMatch(/Reprogramada/);
  });
});

describe('recordatorios', () => {
  it('a un menor solo se le recuerda a través de su tutor', async () => {
    const pending = (await rec.req('GET', `/reminders/pending?date=${monday}`)).body;
    const diego = pending.find((a: any) => a.id === id.apDiego);
    expect(diego.destinatarios).toEqual([{ tipo: 'TUTOR', tutorId: id.mariaSoto, nombre: 'María Soto', whatsapp: true, correo: false }]);
    expect((await rec.req('POST', `/appointments/${id.apDiego}/reminders`, { channel: 'WHATSAPP' })).status).toBe(400);
    const r = await rec.req('POST', `/appointments/${id.apDiego}/reminders`, { channel: 'WHATSAPP', guardianId: id.mariaSoto });
    expect(r.status).toBe(201);
    expect(r.body.enlace).toMatch(/^https:\/\/wa\.me\/525587654321\?text=/);
    expect(r.body.mensaje).toContain('Hola María Soto');
    expect(r.body.mensaje).toContain('Dr. Juan Pérez');
    id.reminder = r.body.id;
  });

  it('confirmar por recordatorio confirma la cita', async () => {
    const r = await rec.req('PATCH', `/reminders/${id.reminder}`, { status: 'CONFIRMADO' });
    expect(r.body.status).toBe('CONFIRMADA');
  });

  it('los clínicos no gestionan recordatorios', async () => {
    expect((await ana.req('GET', '/reminders/pending')).status).toBe(403);
    expect((await ana.req('POST', `/appointments/${id.apCarla}/reminders`, { channel: 'WHATSAPP' })).status).toBe(403);
  });
});

describe('status de citas y alta', () => {
  it('la primera asistencia activa al paciente', async () => {
    const r = await ana.req('POST', `/appointments/${id.apCarla}/status`, { status: 'ASISTIO' });
    expect(r.status).toBe(201);
    expect((await rec.req('GET', `/patients/${id.carla}`)).body.global_status).toBe('ACTIVO');
    expect((await ana.req('POST', `/appointments/${id.apCarla}/status`, { status: 'CANCELO', reason: 'x' })).status).toBe(409);
    expect((await rec.req('POST', `/appointments/${id.apDiego}/status`, { status: 'CANCELO' })).status).toBe(400);
  });

  it('al dar de alta su asignación, el profesional conserva el expediente en solo lectura', async () => {
    const p = (await ana.req('GET', `/patients/${id.carla}`)).body;
    expect(p.acceso).toBe('EDICION');
    const assignment = p.equipo_tratante.find((e: any) => e.profesionalId === id.ana);
    const r = await ana.req('POST', `/assignments/${assignment.id}/status`, { status: 'ALTA', reason: 'Objetivos terapéuticos cumplidos' });
    expect(r.body).toEqual({ ok: true, asignacionCerrada: true });

    // Lectura: sí. Expediente, tutores e historial siguen visibles.
    const after = await ana.req('GET', `/patients/${id.carla}`);
    expect(after.status).toBe(200);
    expect(after.body.acceso).toBe('SOLO_LECTURA');
    expect((await ana.req('GET', '/patients')).body.items.find((x: any) => x.id === id.carla).acceso).toBe('SOLO_LECTURA');
    const hist = (await ana.req('GET', `/patients/${id.carla}/status-history`)).body;
    expect(hist[0]).toMatchObject({ to_status: 'ALTA', profesional: 'Psic. Ana López' });

    // Escritura: no.
    const st = await ana.req('POST', `/patients/${id.carla}/status`, { status: 'ACTIVO', reason: 'Intento' });
    expect(st.status).toBe(403);
    expect(st.body.message).toMatch(/solo lectura/);
    const ap = await ana.req('POST', '/appointments', { patientId: id.carla, professionalId: id.ana,
      serviceTypeId: id.svcPsi, start: at(tuesday, '12:00'), modality: 'PRESENCIAL', roomId: id.room });
    expect(ap.status).toBe(403);

    // Un profesional que nunca la atendió sigue sin verla.
    expect((await luis.req('GET', `/patients/${id.carla}`)).status).toBe(404);
  });

  it('si el paciente regresa, una nueva asignación devuelve el acceso de edición', async () => {
    expect((await rec.req('POST', `/patients/${id.carla}/assignments`, { professionalId: id.ana })).status).toBe(201);
    expect((await ana.req('GET', `/patients/${id.carla}`)).body.acceso).toBe('EDICION');
  });

  it('con una baja también queda en solo lectura', async () => {
    const p = (await ana.req('GET', `/patients/${id.carla}`)).body;
    const assignment = p.equipo_tratante.find((e: any) => e.profesionalId === id.ana);
    const r = await ana.req('POST', `/assignments/${assignment.id}/status`, { status: 'BAJA', reason: 'Dejó de asistir' });
    expect(r.body).toEqual({ ok: true, asignacionCerrada: true });
    const after = await ana.req('GET', `/patients/${id.carla}`);
    expect(after.status).toBe(200);
    expect(after.body.acceso).toBe('SOLO_LECTURA');
    expect((await ana.req('POST', `/patients/${id.carla}/status`, { status: 'ACTIVO', reason: 'Intento' })).status).toBe(403);
  });

  it('el alta global cierra todas las asignaciones y deja el expediente en solo lectura para todo el equipo', async () => {
    // Diego lo atiende el Dr. Pérez; Recepción agrega también a Luis.
    await rec.req('POST', `/patients/${id.diego}/assignments`, { professionalId: id.luis });
    // Un clínico no puede dar alta global si otro profesional sigue atendiendo.
    const blocked = await perez.req('POST', `/patients/${id.diego}/status`, { status: 'ALTA', reason: 'Alta' });
    expect(blocked.status).toBe(409);
    const r = await rec.req('POST', `/patients/${id.diego}/status`, { status: 'ALTA', reason: 'Concluyó tratamiento' });
    expect(r.status).toBe(201);
    expect(r.body.global_status).toBe('ALTA');
    expect(r.body.equipo_tratante).toEqual([]);
    for (const c of [perez, luis]) {
      const p = await c.req('GET', `/patients/${id.diego}`);
      expect(p.status).toBe(200);
      expect(p.body.acceso).toBe('SOLO_LECTURA');
      expect(p.body.tutores).toHaveLength(1);
    }
  });

  it('la bitácora registra las consultas de expediente con su base de acceso', async () => {
    const { body } = await t.director.req('GET', `/audit?patientId=${id.carla}&action=VIEW`);
    const bases = new Set(body.items.map((i: any) => i.access_basis));
    expect(bases).toContain('EQUIPO_TRATANTE');
    expect(bases).toContain('EQUIPO_TRATANTE_ANTERIOR');
    expect(bases).toContain('RECEPCION');
    expect((await t.director.req('GET', '/audit/verify')).body.integra).toBe(true);
  });
});
