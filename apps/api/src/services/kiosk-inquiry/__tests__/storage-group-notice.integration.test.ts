import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { deliverStorageGroupNotice, resolveQuietStorageGroupNotices, STORAGE_GROUP_NOTICE_PREFIX } from '../storage-group-notice.js';

const HOUR = 60 * 60 * 1000;
const text = { subject: 'SDカード', body: 'SDカードに書き込めなくなっています。' };
const label = async (clientId: string) => `端末${clientId.slice(-1)}`;

describe('grouped SD notices', () => {
  let signal: string;
  let key: string;
  let a: string;
  let b: string;
  const unmonitored = `zero2w-${randomUUID()}`;
  beforeEach(() => {
    vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '');
    signal = `test-${randomUUID()}`; key = `${STORAGE_GROUP_NOTICE_PREFIX}${signal}`;
    const run = randomUUID().slice(0, 8);
    a = `raspi4-test-${run}-A`; b = `raspi4-test-${run}-B`;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.kioskInquiryThread.deleteMany({ where: { noticeKey: key } });
    await prisma.clientLog.deleteMany({ where: { clientId: { in: [a, b, unmonitored] } } });
    await prisma.clientStatus.deleteMany({ where: { clientId: { in: [a, b, unmonitored] } } });
  });
  const log = (clientId: string, createdAt: Date, level = 'ERROR') => prisma.clientLog.create({
    data: { clientId, level, message: '', createdAt, context: { category: 'storage_health', signal } }
  });
  const seen = (clientId: string, lastSeen: Date) => prisma.clientStatus.upsert({
    where: { clientId },
    create: { clientId, hostname: clientId, ipAddress: '127.0.0.1', cpuUsage: 0, memoryUsage: 0, diskUsage: 0, lastSeen },
    update: { lastSeen }
  });
  const thread = () => prisma.kioskInquiryThread.findFirstOrThrow({
    where: { noticeKey: key }, include: { messages: { orderBy: { createdAt: 'asc' } } }
  });

  it('keeps one thread for every terminal, posts the list when a terminal joins and repeats it hourly', async () => {
    const t0 = new Date();
    await log(a, t0);
    await deliverStorageGroupNotice(a, signal, true, text, label, t0);
    expect(await thread()).toMatchObject({ noticeTitle: '端末A SDカード', noticeResolvedAt: null });

    await log(b, new Date(t0.getTime() + 60_000));
    await log(unmonitored, new Date(t0.getTime() + 60_000));
    await prisma.kioskInquiryThread.updateMany({ where: { noticeKey: key }, data: { receiverUnread: false } });
    await deliverStorageGroupNotice(b, signal, true, text, label, new Date(t0.getTime() + 60_000));
    const joined = await thread();
    expect(joined).toMatchObject({ noticeTitle: 'SDカード 2台', receiverUnread: true });
    const list = `2台で${text.body}\n端末A、端末B`;
    expect(joined.messages.map((message) => message.body)).toEqual([text.body, list]);

    await deliverStorageGroupNotice(a, signal, true, text, label, new Date(t0.getTime() + 2 * 60_000));
    expect((await thread()).messages).toHaveLength(2);
    await deliverStorageGroupNotice(a, signal, true, text, label, new Date(t0.getTime() + 60_000 + HOUR));
    const repeated = await thread();
    expect(repeated.messages.map((message) => message.body)).toEqual([text.body, list, list]);
    expect(await prisma.kioskInquiryThread.count({ where: { noticeKey: key } })).toBe(1);
  });

  it('adds the reporting terminal even before its log row is visible', async () => {
    await deliverStorageGroupNotice(a, signal, false, text, label);
    expect((await thread()).noticeTitle).toBe('端末A SDカード');
  });

  it('closes quietly only after 48 quiet hours with every member terminal still reporting', async () => {
    const t0 = new Date();
    await log(a, t0); await log(b, t0);
    await deliverStorageGroupNotice(a, signal, true, text, label, t0);
    const later = new Date(t0.getTime() + 49 * HOUR);

    await seen(a, new Date(t0.getTime() + 47 * HOUR)); await seen(b, new Date(t0.getTime() + 47 * HOUR));
    await resolveQuietStorageGroupNotices(new Date(t0.getTime() + 47 * HOUR));
    expect((await thread()).noticeResolvedAt).toBeNull();

    await seen(a, later); await seen(b, new Date(later.getTime() - 16 * 60_000));
    await resolveQuietStorageGroupNotices(later);
    expect((await thread()).noticeResolvedAt).toBeNull();

    await seen(b, later);
    const before = await thread();
    await resolveQuietStorageGroupNotices(later);
    const closed = await thread();
    expect(closed.noticeResolvedAt).toEqual(later);
    expect(closed.messages).toHaveLength(before.messages.length);
    expect(closed.receiverUnread).toBe(before.receiverUnread);
  });

  it('does not close while a member terminal has never reported a status', async () => {
    const t0 = new Date();
    await log(a, t0); await log(b, t0);
    await deliverStorageGroupNotice(a, signal, true, text, label, t0);
    const later = new Date(t0.getTime() + 49 * HOUR);
    await seen(a, later);
    await resolveQuietStorageGroupNotices(later);
    expect((await thread()).noticeResolvedAt).toBeNull();
  });
});
