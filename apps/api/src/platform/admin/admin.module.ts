import { Module } from '@nestjs/common';
import { AdminPlansController } from './admin-plans.controller.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { NotificationSettingsController } from './notification-settings.controller.js';
import { NotificationSettingsService } from './notification-settings.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  controllers: [AdminController, AdminPlansController, NotificationSettingsController],
  imports: [TenancyModule, NotificationsModule],
  providers: [AdminService, NotificationSettingsService],
})
export class AdminModule {}
