'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, MessageCircle } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { APPOINTMENT_STATUS, MODALITY, REMINDER_STATUS, fmtDateLong, capFirst, fmtTime, localDate } from '@/lib/labels';
import { Alert, Badge, Button, Empty, Input, PageHeader, Spinner } from '@/components/ui';

interface Recipient { tipo: 'PACIENTE' | 'TUTOR'; tutorId: string | null; nombre: string; whatsapp: boolean; correo: boolean }
interface Row {
  id: string; start: string; status: string; modality: string; paciente: string; profesional: string;
  destinatarios: Recipient[];
  recordatorios: { id: string; status: string; canal: string; destinatario: string; enviado: string | null }[];
}

export default function RemindersPage() {
  const qc = useQueryClient();
  const [date, setDate] = useState(() => localDate(new Date(Date.now() + 86400_000)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const list = useQuery<Row[]>({ queryKey: ['reminders', date], queryFn: () => api('/reminders/pending', { query: { date } }) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['reminders', date] });

  async function send(appointmentId: string, channel: 'WHATSAPP' | 'EMAIL', guardianId: string | null) {
    // La ventana se abre antes de la llamada para que el navegador no la bloquee como emergente.
    const win = window.open('about:blank', '_blank');
    setBusy(`${appointmentId}${channel}${guardianId}`); setError(null);
    try {
      const r = await api<{ enlace: string }>(`/appointments/${appointmentId}/reminders`, { method: 'POST', body: { channel, guardianId } });
      if (win) win.location.href = r.enlace; else window.location.href = r.enlace;
      refresh();
    } catch (e) { win?.close(); setError(errorText(e)); } finally { setBusy(null); }
  }

  async function respond(reminderId: string, status: string) {
    setBusy(reminderId + status); setError(null);
    try { await api(`/reminders/${reminderId}`, { method: 'PATCH', body: { status } }); refresh(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }

  const pending = list.data?.filter((a) => !a.recordatorios.length).length ?? 0;
  return (
    <>
      <PageHeader title="Recordatorios" subtitle={<span>{capFirst(fmtDateLong(`${date}T12:00:00`))}{list.data ? ` · ${pending} sin enviar` : ''}</span>}
        actions={<Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-44" aria-label="Fecha" />} />
      <p className="mb-4 text-sm text-slate-600">
        Al pulsar WhatsApp o Correo se abre el mensaje ya redactado; solo hay que enviarlo. Después registra la respuesta del paciente:
        “Confirmó” confirma la cita y “Canceló” la cancela.
      </p>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      {list.isLoading ? <Spinner /> : !list.data?.length ? <Empty>No hay citas vigentes ese día.</Empty> : (
        <ul className="space-y-3">
          {list.data.map((a) => {
            const last = a.recordatorios.at(-1);
            return (
              <li key={a.id} className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{fmtTime(a.start)} · {a.paciente}</p>
                    <p className="text-sm text-slate-600">{a.profesional} · {MODALITY[a.modality]}</p>
                  </div>
                  <div className="flex gap-1.5">
                    <Badge tone={APPOINTMENT_STATUS[a.status].tone}>{APPOINTMENT_STATUS[a.status].label}</Badge>
                    {last && <Badge tone={REMINDER_STATUS[last.status].tone}>Recordatorio: {REMINDER_STATUS[last.status].label}</Badge>}
                  </div>
                </div>
                <div className="mt-3 space-y-2">
                  {!a.destinatarios.length && <Alert tone="amber">El paciente es menor y no tiene tutores que reciban recordatorios.</Alert>}
                  {a.destinatarios.map((d) => (
                    <div key={d.tutorId ?? 'p'} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="min-w-48">{d.nombre} <span className="text-slate-500">({d.tipo === 'TUTOR' ? 'tutor' : 'paciente'})</span></span>
                      <Button size="sm" variant="secondary" disabled={!d.whatsapp} loading={busy === `${a.id}WHATSAPP${d.tutorId}`}
                        title={d.whatsapp ? '' : 'Sin celular válido'} onClick={() => send(a.id, 'WHATSAPP', d.tutorId)}>
                        <MessageCircle className="size-4 text-emerald-600" />WhatsApp
                      </Button>
                      <Button size="sm" variant="secondary" disabled={!d.correo} loading={busy === `${a.id}EMAIL${d.tutorId}`}
                        title={d.correo ? '' : 'Sin correo'} onClick={() => send(a.id, 'EMAIL', d.tutorId)}>
                        <Mail className="size-4" />Correo
                      </Button>
                    </div>
                  ))}
                </div>
                {last && last.status === 'ENVIADO' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-sm">
                    <span className="text-slate-600">Respuesta:</span>
                    <Button size="sm" loading={busy === last.id + 'CONFIRMADO'} onClick={() => respond(last.id, 'CONFIRMADO')}>Confirmó</Button>
                    <Button size="sm" variant="danger" loading={busy === last.id + 'CANCELADO_POR_PACIENTE'} onClick={() => respond(last.id, 'CANCELADO_POR_PACIENTE')}>Canceló</Button>
                    <Button size="sm" variant="ghost" loading={busy === last.id + 'SIN_RESPUESTA'} onClick={() => respond(last.id, 'SIN_RESPUESTA')}>Sin respuesta</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
