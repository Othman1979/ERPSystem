import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { PlatformAdmin, TenantOptional } from '../../common/decorators/auth.decorators.js';
import {
  NotificationSettingsDto,
  NotificationTestResultDto,
  TestNotificationDto,
  UpdateNotificationSettingsDto,
} from './dto/notification-settings.dto.js';
import { NotificationSettingsService } from './notification-settings.service.js';

@ApiTags('admin')
@Controller('admin/notification-settings')
@PlatformAdmin()
@TenantOptional()
export class NotificationSettingsController {
  constructor(private readonly notifications: NotificationSettingsService) {}

  @Get()
  @ApiOkResponse({ type: NotificationSettingsDto })
  get() {
    return this.notifications.get();
  }

  @Put()
  @ApiOkResponse({ type: NotificationSettingsDto })
  update(@Body() dto: UpdateNotificationSettingsDto) {
    return this.notifications.update(dto);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: NotificationTestResultDto })
  sendTest(@Body() dto: TestNotificationDto) {
    return this.notifications.sendTest(dto);
  }
}
