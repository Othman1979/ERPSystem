import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContext } from '../cls/cls.types.js';
import {
  IS_PLATFORM_ADMIN_KEY,
  IS_PUBLIC_KEY,
  REQUIRED_MODULE_KEY,
  TENANT_OPTIONAL_KEY,
  type TenantModule,
} from '../decorators/auth.decorators.js';
import { DomainError } from '../errors/domain.error.js';
import { ErrorCode } from '../errors/error-codes.js';

@Injectable()
export class ModulesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) ||
      this.reflector.getAllAndOverride<boolean>(TENANT_OPTIONAL_KEY, targets) ||
      this.reflector.getAllAndOverride<boolean>(IS_PLATFORM_ADMIN_KEY, targets)
    ) {
      return true;
    }
    const required = this.reflector.getAllAndOverride<TenantModule | null>(REQUIRED_MODULE_KEY, targets);
    if (required === undefined || required === null) return true;
    const modules = ClsServiceManager.getClsService<RequestContext>().get('modules');
    if (modules?.has(required)) return true;
    throw new DomainError(ErrorCode.MODULE_NOT_ENABLED, `The ${required} module is not enabled for this tenant`);
  }
}
