import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { UsersService, createUserSchema, updateUserSchema, CreateUser, UpdateUser } from './users.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();

@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('staff')
  @RequirePermissions('staff:read')
  staff(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.users.staff(a, m); }

  @Get('users')
  @RequirePermissions('users:manage')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.users.list(a, m); }

  @Post('users')
  @RequirePermissions('users:manage')
  create(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(createUserSchema)) b: CreateUser) {
    return this.users.create(a, b, m);
  }

  @Patch('users/:id')
  @RequirePermissions('users:manage')
  update(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(updateUserSchema)) b: UpdateUser) {
    return this.users.update(a, id, b, m);
  }

  @Post('users/:id/reset-password')
  @HttpCode(200)
  @RequirePermissions('users:manage')
  resetPassword(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.users.resetPassword(a, id, m);
  }

  @Post('users/:id/reset-mfa')
  @HttpCode(200)
  @RequirePermissions('users:manage')
  resetMfa(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.users.resetMfa(a, id, m);
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  @RequirePermissions('users:manage')
  revoke(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.users.revokeSessions(a, id, m);
  }
}
