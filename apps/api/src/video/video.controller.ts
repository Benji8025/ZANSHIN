import { Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { VideoService } from './video.service';
import { Public, RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
const guestCode = new ZodPipe(z.string().regex(/^[A-Za-z0-9_-]{30,64}$/, 'Enlace inválido'));

/** Videollamada (Fase 5b): Jitsi propio con JWT; sin grabación. */
@Controller()
export class VideoController {
  constructor(private readonly video: VideoService) {}

  @Get('appointments/:id/video')
  @RequirePermissions('video:host')
  host(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.video.host(a, id, m); }

  @Post('appointments/:id/video/guest-link')
  @RequirePermissions('agenda:manage_all', 'video:host')
  guestLink(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.video.guestLink(a, id, m); }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('public/video/:code')
  guest(@Meta() m: RequestMeta, @Param('code', guestCode) code: string) { return this.video.guest(code, m); }
}
