import { Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';

/** Cualquier usuario con sesión ve y marca sus propios avisos. */
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query('sinLeer') unread?: string) {
    return this.notifications.list(a, m, unread === 'true');
  }

  @Get('unread-count')
  count(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.notifications.unreadCount(a, m);
  }

  @Post('read-all')
  readAll(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query('link') link?: string) {
    return this.notifications.markRead(a, m, undefined, link?.slice(0, 300));
  }

  @Post(':id/read')
  read(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.markRead(a, m, id);
  }
}
