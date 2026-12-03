import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContext } from '../cls/cls.types.js';
import { PlatformAdmin, Public, RequiresModule, TenantOptional } from '../decorators/auth.decorators.js';
import { DomainError } from '../errors/domain.error.js';
import { ErrorCode } from '../errors/error-codes.js';
import { ModulesGuard } from './modules.guard.js';

@RequiresModule('TRADE')
class TradeController {
  summary() {}

  @RequiresModule('PAYROLL')
  payroll() {}
}

@RequiresModule('TRADE')
class TreasuryLookupController {
  @RequiresModule(null)
  outstandingInvoices() {}
}

@Public()
class PublicController {
  route() {}
}

@TenantOptional()
class OptionalController {
  route() {}
}

@PlatformAdmin()
class PlatformController {
  route() {}
}

type ControllerType = new (...args: never[]) => object;
type RouteHandler = (...args: never[]) => unknown;

function context(controller: ControllerType, handler: RouteHandler): ExecutionContext {
  return { getClass: () => controller, getHandler: () => handler } as unknown as ExecutionContext;
}

function run(guard: ModulesGuard, controller: ControllerType, handler: RouteHandler, modules: string[]) {
  const cls = ClsServiceManager.getClsService<RequestContext>();
  return cls.runWith({ modules: new Set(modules) } as RequestContext, async () =>
    guard.canActivate(context(controller, handler)),
  );
}

describe('ModulesGuard', () => {
  const guard = new ModulesGuard(new Reflector());

  it('requires the class module when the handler has no override', async () => {
    await expect(run(guard, TradeController, TradeController.prototype.summary, ['TRADE'])).resolves.toBe(true);
    const error = await run(guard, TradeController, TradeController.prototype.summary, []).catch((reason) => reason);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(ErrorCode.MODULE_NOT_ENABLED);
    expect((error as DomainError).getStatus()).toBe(403);
  });

  it('lets handler metadata override the class module', async () => {
    await expect(run(guard, TradeController, TradeController.prototype.payroll, ['TRADE'])).rejects.toBeInstanceOf(
      DomainError,
    );
    await expect(run(guard, TradeController, TradeController.prototype.payroll, ['PAYROLL'])).resolves.toBe(true);
  });

  it('allows a handler-level CORE override of its controller module', async () => {
    await expect(
      run(guard, TreasuryLookupController, TreasuryLookupController.prototype.outstandingInvoices, []),
    ).resolves.toBe(true);
  });

  it.each([
    [PublicController, PublicController.prototype.route],
    [OptionalController, OptionalController.prototype.route],
    [PlatformController, PlatformController.prototype.route],
  ])('skips module enforcement for bypassed controller metadata', async (controller, handler) => {
    await expect(run(guard, controller, handler, [])).resolves.toBe(true);
  });
});
