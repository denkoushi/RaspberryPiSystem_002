import type { FastifyInstance } from 'fastify';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { authorizeRoles } from '../../../lib/auth.js';
import { ApiError } from '../../../lib/errors.js';
import { throwIfPrismaNotFound } from '../../../lib/prisma-errors.js';
import { EmployeeService } from '../../../services/tools/employee.service.js';
import { LoanService } from '../../../services/tools/loan.service.js';
import { employeeParamsSchema } from './schemas.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

export function registerEmployeeDeleteRoute(app: FastifyInstance, employeeService: EmployeeService): void {
  const canEdit = authorizeRoles('ADMIN', 'MANAGER');
  const loanService = new LoanService();

  app.delete('/employees/:id', { preHandler: canEdit, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const params = employeeParamsSchema.parse(request.params);
    try {
      // 削除前に未返却の貸出記録の存在を確認
      // 未返却かつ未取消のLoanのみをカウント（履歴は保持するがブロックしない）
      const activeLoanCount = await loanService.countActiveLoansForEmployee(params.id);

      if (activeLoanCount > 0) {
        throw new ApiError(400, `この従業員には未返却の貸出記録が${activeLoanCount}件存在するため、削除できません。先にすべての貸出を返却してください。`);
      }

      // 返却済みの貸出記録があっても削除可能（履歴は保持される）
      const employee = await employeeService.delete(params.id);
      return { employee };
    } catch (error) {
      throwIfPrismaNotFound(error, '従業員が見つかりません');
      // 点検記録やトルク講習記録などの外部キーは従業員の削除を制限する。
      if (error instanceof PrismaClientKnownRequestError && error.code === 'P2003') {
        request.log.error({
          employeeId: params.id,
          errorCode: error.code,
          errorMeta: error.meta,
        }, 'P2003エラー: 関連記録があるため従業員を削除できません');
        throw new ApiError(400, '点検記録などの記録が残っている従業員は削除できません。');
      }
      // ApiErrorの場合はそのまま再スロー
      if (error instanceof ApiError) {
        throw error;
      }
      throw error;
    }
  });
}

