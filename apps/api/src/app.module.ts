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
      controllers: [HealthController, AuthController, UsersController, AuditController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DbService, CryptoService, AuditService, AuthService, UsersService,
        // Orden de guards: límite de peticiones → sesión/MFA → permisos por rol.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_GUARD, useClass: PolicyGuard },
      ],
    };
  }
}
