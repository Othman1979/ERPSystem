import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsOptional, MaxLength, ValidateIf } from 'class-validator';

export class UpdateNotificationSettingsDto {
  @ApiProperty()
  @IsBoolean()
  signupNotifyEnabled!: boolean;

  @ApiPropertyOptional({ type: 'string', nullable: true, maxLength: 254 })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsEmail()
  @MaxLength(254)
  signupNotifyEmail?: string | null;
}

export class TestNotificationDto {
  @ApiPropertyOptional({ maxLength: 254 })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;
}

export class NotificationSettingsDto {
  @ApiProperty()
  signupNotifyEnabled!: boolean;

  @ApiProperty({ type: 'string', nullable: true })
  signupNotifyEmail!: string | null;

  @ApiProperty()
  mailerConfigured!: boolean;

  @ApiProperty()
  fromEmail!: string;
}

export class NotificationTestResultDto {
  @ApiProperty()
  sent!: boolean;
}
