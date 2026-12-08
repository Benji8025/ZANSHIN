import { Controller, DynamicModule, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_CONFIG, AppConfig } from './config';
import { DbService } from './db/db.service';
import { CryptoService } from './common/crypto.service';
import { AuditService } from './audit/audit.service';
import { AuditController } from './audit/audit.controller';
import { AuthService } from './auth/auth.service';
import { AuthController } from './auth/auth.controller';
import { SessionGuard } from './auth/session.guard';
import { PolicyGuard } from './policy/policy.guard';
import { Public } from './policy/policy.decorators';
import { UsersService } from './users/users.service';
import { UsersController } from './users/users.controller';
import { PatientsService } from './patients/patients.service';
import { PatientsController } from './patients/patients.controller';
import { CatalogController } from './catalog/catalog.controller';
import { SchedulesController } from './agenda/schedules.controller';
import { AppointmentsService } from './agenda/appointments.service';
import { AppointmentsController } from './agenda/appointments.controller';
import { RemindersService } from './reminders/reminders.service';
import { RemindersController } from './reminders/reminders.controller';
import { NotificationsService } from './notifications/notifications.service';
import { NotificationsController } from './notifications/notifications.controller';
import { ClinicalService } from './clinical/clinical.service';
import { NotesService } from './clinical/notes.service';
import { SharesService } from './clinical/shares.service';
import { ClinicalController } from './clinical/clinical.controller';
import { PrescriptionsService } from './psychiatry/prescriptions.service';
import { MedicationsService } from './psychiatry/medications.service';
import { StudiesService } from './psychiatry/studies.service';
import { PsychiatryController } from './psychiatry/psychiatry.controller';
import { PsychometricsService } from './evaluation/psychometrics.service';
import { ReportsService } from './evaluation/reports.service';
import { EvaluationController } from './evaluation/evaluation.controller';
import { LettersService } from './documents/letters.service';
import { ConsentsService } from './documents/consents.service';
import { DocumentsController } from './documents/documents.controller';
import { BillingService } from './billing/billing.service';
import { BillingController } from './billing/billing.controller';
import { VideoService } from './video/video.service';
import { VideoController } from './video/video.controller';
import { MessagingService } from './messaging/messaging.service';
import { AutoRemindersService } from './reminders/auto-reminders.service';
import { AutoRemindersController } from './reminders/auto-reminders.controller';
import { PacService } from './invoicing/pac.service';
import { InvoicingService } from './invoicing/invoicing.service';
import { InvoicingController } from './invoicing/invoicing.controller';
import { DashboardService } from './reports/dashboard.service';
import { DashboardController } from './reports/dashboard.controller';
import { FeesService } from './fees/fees.service';
import { ArcoController } from './arco/arco.controller';
import { ArcoService } from './arco/arco.service';
import { FeesController } from './fees/fees.controller';

@Controller('health')
class HealthController {
  @Public() @Get() health() { return { ok: true }; }
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
      controllers: [HealthController, AuthController, UsersController, AuditController, PatientsController,
        CatalogController, SchedulesController, AppointmentsController, RemindersController,
        NotificationsController, ClinicalController, PsychiatryController,
        EvaluationController, DocumentsController, BillingController, VideoController, AutoRemindersController, InvoicingController, DashboardController, FeesController, ArcoController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DbService, CryptoService, AuditService, AuthService, UsersService,
        PatientsService, AppointmentsService, RemindersService,
        NotificationsService, ClinicalService, NotesService, SharesService,
        PrescriptionsService, MedicationsService, StudiesService,
        PsychometricsService, ReportsService, LettersService, ConsentsService, BillingService, VideoService, MessagingService, AutoRemindersService, PacService, InvoicingService, DashboardService, FeesService, ArcoService,
        // Orden de guards: límite de peticiones → sesión/MFA → permisos por rol.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_GUARD, useClass: PolicyGuard },
      ],
    };
  }
}
