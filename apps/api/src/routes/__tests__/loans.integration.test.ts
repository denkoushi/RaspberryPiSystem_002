import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { MeasuringInstrumentLoanEventService } from '../../services/measuring-instruments/measuring-instrument-loan-event.service.js';
import {
  createAuthHeader,
  createTestClientDevice,
  createTestEmployee,
  createTestItem,
  createTestMeasuringInstrumentWithTag,
  createTestUser
} from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

describe('POST /api/tools/loans/borrow', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let closeServer: (() => Promise<void>) | null = null;
  let clientId: string;
  let clientApiKey: string;
  let employeeId: string;
  let itemId: string;
  let employeeTagUid: string;
  let itemTagUid: string;

  beforeAll(async () => {
    app = await buildServer();
    closeServer = async () => {
      await app.close();
    };
  });

  beforeEach(async () => {
    const client = await createTestClientDevice();
    clientId = client.id;
    clientApiKey = client.apiKey;
    const employee = await createTestEmployee();
    employeeId = employee.id;
    employeeTagUid = employee.nfcTagUid ?? '';
    const item = await createTestItem();
    itemId = item.id;
    itemTagUid = item.nfcTagUid ?? '';
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  it('should borrow an item successfully', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid,
        employeeTagUid,
        note: 'Test borrow',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toHaveProperty('loan');
    expect(body.loan.itemId).toBe(itemId);
    expect(body.loan.employeeId).toBe(employeeId);
  });

  it('deduplicates concurrent offline events and keeps readAt separate from reception time', async () => {
    const readAt = new Date(Date.now() - 60_000).toISOString();
    const eventKey = randomUUID();
    const request = {
      method: 'POST' as const, url: '/api/tools/loans/borrow',
      headers: { 'x-client-key': clientApiKey },
      payload: { itemTagUid, employeeTagUid, eventKey, readAt },
    };
    const responses = await Promise.all([app.inject(request), app.inject(request)]);
    expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
    const loanId = responses[0].json().loan.id;
    expect(responses[1].json().loan.id).toBe(loanId);
    const loan = await prisma.loan.findUniqueOrThrow({ where: { id: loanId } });
    expect(loan.borrowedAt.toISOString()).toBe(readAt);
    expect(loan.borrowReceivedAt!.getTime()).toBeGreaterThan(Date.parse(readAt));
    expect(await prisma.transaction.count({ where: { loanId, action: 'BORROW' } })).toBe(1);

    const returnRequest = {
      method: 'POST' as const, url: '/api/tools/loans/return',
      headers: { 'x-client-key': clientApiKey },
      payload: { loanId, eventKey: randomUUID(), readAt },
    };
    const returns = await Promise.all([app.inject(returnRequest), app.inject(returnRequest)]);
    expect(returns.map(response => response.statusCode)).toEqual([200, 200]);
    const returned = await prisma.loan.findUniqueOrThrow({ where: { id: loanId } });
    expect(returned.returnedAt!.toISOString()).toBe(readAt);
    expect(returned.returnReceivedAt!.getTime()).toBeGreaterThan(Date.parse(readAt));
    expect(await prisma.transaction.count({ where: { loanId, action: 'RETURN' } })).toBe(1);
  });

  it('計測機器を持出一覧から返却すると、サイネージの持出中から外れる', async () => {
    const { instrument, rfidTagUid } = await createTestMeasuringInstrumentWithTag();
    const headers = { 'x-client-key': clientApiKey };
    const shownOnSignage = async () =>
      (await new MeasuringInstrumentLoanEventService().getTodayBorrowedRowsJst()).some(
        (row) => row.managementNumber === instrument.managementNumber
      );
    const borrowed = await app.inject({
      method: 'POST',
      url: '/api/measuring-instruments/borrow',
      headers,
      payload: { instrumentTagUid: rfidTagUid, employeeTagUid }
    });
    expect(borrowed.statusCode).toBe(200);
    expect(await shownOnSignage()).toBe(true);

    const loanId = borrowed.json().loan.id as string;
    const returned = await app.inject({ method: 'POST', url: '/api/tools/loans/return', headers, payload: { loanId } });
    expect(returned.statusCode).toBe(200);
    expect(await shownOnSignage()).toBe(false);
    const event = await prisma.measuringInstrumentLoanEvent.findFirstOrThrow({
      where: { managementNumber: instrument.managementNumber, action: '返却' }
    });
    expect(event.eventAt.toISOString()).toBe(returned.json().loan.returnedAt);
    expect(event.raw).toMatchObject({ loanId, clientId, name: instrument.name });
  });

  it('should return 404 for non-existent item', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid: 'NON_EXISTENT_TAG',
        employeeTagUid,
      },
    });

    expect(response.statusCode).toBe(404);
  });

  it('should return 404 for non-existent employee', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid,
        employeeTagUid: 'NON_EXISTENT_TAG',
      },
    });

    expect(response.statusCode).toBe(404);
  });

  it('should return 409 for already borrowed item', async () => {
    const item2 = await createTestItem();

    // First borrow
    const firstBorrowResponse = await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid: item2.nfcTagUid ?? '',
        employeeTagUid,
      },
    });

    expect(firstBorrowResponse.statusCode).toBe(200);

    // Try to borrow again (should fail)
    const response = await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid: item2.nfcTagUid ?? '',
        employeeTagUid,
      },
    });

    // Should fail if item is already borrowed
    expect(response.statusCode).toBe(409);
    const body = response.json();
    expect(body.message).toContain('貸出中');
    expect(body.errorCode).toBe('ASSET_ALREADY_ON_LOAN');
  });

  it('同一アイテムへの同時貸出は1件だけ成功する', async () => {
    const requests = Array.from({ length: 8 }, () =>
      app.inject({
        method: 'POST',
        url: '/api/tools/loans/borrow',
        headers: {
          'Content-Type': 'application/json',
          'x-client-key': clientApiKey,
        },
        payload: { itemTagUid, employeeTagUid },
      }),
    );

    const responses = await Promise.all(requests);
    expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(7);
    for (const response of responses.filter((candidate) => candidate.statusCode === 409)) {
      expect(response.json().errorCode).toBe('ASSET_ALREADY_ON_LOAN');
    }

    const activeLoans = await prisma.loan.findMany({
      where: { itemId, returnedAt: null, cancelledAt: null },
      select: { id: true },
    });
    expect(activeLoans).toHaveLength(1);
    expect(
      await prisma.transaction.count({
        where: { loanId: activeLoans[0]!.id, action: 'BORROW' },
      }),
    ).toBe(1);
  });
});

describe('GET /api/tools/loans/active', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let closeServer: (() => Promise<void>) | null = null;
  let clientId: string;
  let clientApiKey: string;
  let employeeTagUid: string;
  let itemTagUid: string;

  beforeAll(async () => {
    app = await buildServer();
    closeServer = async () => {
      await app.close();
    };
  });

  beforeEach(async () => {
    const client = await createTestClientDevice();
    clientId = client.id;
    clientApiKey = client.apiKey;
    const employee = await createTestEmployee();
    employeeTagUid = employee.nfcTagUid ?? '';
    const item = await createTestItem();
    itemTagUid = item.nfcTagUid ?? '';

    // Create an active loan
    await app.inject({
      method: 'POST',
      url: '/api/tools/loans/borrow',
      headers: {
        'Content-Type': 'application/json',
        'x-client-key': clientApiKey,
      },
      payload: {
        itemTagUid,
        employeeTagUid,
      },
    });
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  it('should return active loans', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/tools/loans/active',
      headers: {
        'x-client-key': clientApiKey,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toHaveProperty('loans');
    expect(Array.isArray(body.loans)).toBe(true);
    expect(body.loans.length).toBeGreaterThan(0);
  });

  it('should return 401 without client key', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/tools/loans/active',
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('PUT /api/tools/loans/:id/client', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let closeServer: (() => Promise<void>) | null = null;
  let token: string;
  let targetClientId: string;
  let loanId: string;

  beforeAll(async () => {
    app = await buildServer();
    closeServer = async () => {
      await app.close();
    };
  });

  beforeEach(async () => {
    const manager = await createTestUser('MANAGER');
    token = manager.token;

    const client = await createTestClientDevice();
    targetClientId = client.id;
    const employee = await createTestEmployee();
    const item = await createTestItem();

    const loan = await prisma.loan.create({
      data: {
        itemId: item.id,
        employeeId: employee.id,
        clientId: null,
      },
    });
    loanId = loan.id;
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  it('active loanにclientIdを再紐付けできる', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/api/tools/loans/${loanId}/client`,
      headers: {
        ...createAuthHeader(token),
        'Content-Type': 'application/json',
      },
      payload: {
        clientId: targetClientId,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.loan.clientId).toBe(targetClientId);
    expect(body.loan.client.id).toBe(targetClientId);
  });

  it('未認証では401を返す', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/api/tools/loans/${loanId}/client`,
      headers: { 'Content-Type': 'application/json' },
      payload: {
        clientId: targetClientId,
      },
    });

    expect(response.statusCode).toBe(401);
  });
});
