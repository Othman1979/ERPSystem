import { Module } from '@nestjs/common';
import { NotificationMailer } from './notification-mailer.service.js';
import { SignupNotificationService } from './signup-notification.service.js';

@Module({
  providers: [NotificationMailer, SignupNotificationService],
  exports: [NotificationMailer, SignupNotificationService],
})
export class NotificationsModule {}
