import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { DatabaseError } from 'pg';

const CONSTRAINT_MESSAGES: Record<string, string> = {
  appointments_no_overlap_professional: 'El profesional ya tiene una cita en ese horario',
  appointments_no_overlap_room: 'El consultorio ya está ocupado en ese horario',
  appointments_no_overlap_patient: 'El paciente ya tiene otra cita en ese horario',
  care_assignments_one_open: 'Ese profesional ya está asignado a este paciente',
  patients_curp_bidx: 'Ya existe un paciente con esa CURP',
  note_shares_one_open: 'Ya hay una solicitud o propuesta abierta entre esos profesionales para este paciente',
  clinical_notes_one_per_appointment: 'Ya existe tu nota de esa cita',
  cash_sessions_one_open: 'Ya hay una caja abierta',
  charges_one_per_appointment: 'Esa cita ya tiene un cargo',
  invoices_one_global: 'Ya hay una factura global vigente (o por emitir) de ese mes',
  invoices_uuid_key: 'Ese folio fiscal ya está registrado en otra factura',
  professional_fee_rates_user_id_valid_from_key: 'Ya hay un porcentaje con esa fecha de inicio para este profesional',
  invoice_items_payment_invoiced: 'El pago ya está en una factura vigente',
  payments_invoiced: 'El pago está facturado: cancela primero la factura',
  invoices_clinic_id_series_folio_key: 'Ese folio de factura ya existe; revisa la serie en Configuración',
};

/** Traduce errores de PostgreSQL a respuestas HTTP comprensibles, sin filtrar detalles internos. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errores');

  catch(err: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (err instanceof HttpException) {
      const body = err.getResponse();
      return reply.code(err.getStatus()).send(
        typeof body === 'string' ? { statusCode: err.getStatus(), message: body } : { statusCode: err.getStatus(), ...body });
    }
    if (err instanceof DatabaseError) {
      const send = (status: number, message: string) => reply.code(status).send({ statusCode: status, message });
      switch (err.code) {
        case '23P01':
        case '23505':
          return send(409, CONSTRAINT_MESSAGES[err.constraint ?? ''] ?? 'El registro entra en conflicto con otro existente');
        case '42501':
          return send(403, err.message.includes('row-level security')
            ? 'No tienes permiso sobre este registro' : err.message);
        case '23503':
          return send(400, 'Hace referencia a un registro que no existe');
        case '23514':
        case '22007':
        case '22P02':
          return send(400, 'Datos inválidos');
      }
    }
    this.logger.error(err instanceof Error ? err.stack ?? err.message : String(err));
    return reply.code(500).send({ statusCode: 500, message: 'Error interno' });
  }
}
