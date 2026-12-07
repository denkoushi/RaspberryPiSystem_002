import { createDeviceReadRateLimit } from '../../../lib/device-read-rate-limit.js';
import { toLoanResponse } from '../../../lib/loan-response.js';
import type { FastifyInstance } from 'fastify';
import { authorizeRoles } from '../../../lib/auth.js';
import { LoanService } from '../../../services/tools/loan.service.js';
import { activeLoanQuerySchema } from './schemas.js';

export function registerActiveLoansRoute(app: FastifyInstance, loanService: LoanService): void {
  const canView = authorizeRoles('ADMIN', 'MANAGER', 'VIEWER');

  app.get('/active', { config: { rateLimit: createDeviceReadRateLimit() } }, async (request, reply) => {
    const query = activeLoanQuerySchema.parse(request.query);

    // クライアントキーがあれば優先的にデバイス認証とみなす
    const headerKey = request.headers['x-client-key'];
    if (headerKey) {
      try {
        await loanService.resolveClientId(query.clientId, headerKey);
      } catch (error) {
        // 管理画面は既定キーとJWTを同時に送るため、キーが通らなければJWTで判定する
        if (!request.headers.authorization) throw error;
        await canView(request, reply);
      }
    } else {
      await canView(request, reply);
    }

    // キオスク画面では、クライアントキー認証があっても全件表示する
    // （異なるAPIキーで作成された貸出も含めて表示するため）
    // clientIdがクエリパラメータで明示的に指定されている場合のみフィルタリング
    const loans = await loanService.findActive({ clientId: query.clientId });

    return { loans: loans.map(toLoanResponse) };
  });
}

