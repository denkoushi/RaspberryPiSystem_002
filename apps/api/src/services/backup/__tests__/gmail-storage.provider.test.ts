import { describe, expect, it, vi, beforeEach } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { GmailStorageProvider } from '../storage/gmail-storage.provider.js';
import { GmailApiClient } from '../gmail-api-client.js';
import { GmailOAuthService } from '../gmail-oauth.service.js';
import { AdaptiveRateController } from '../adaptive-rate-controller.js';

// GmailApiClientをモック
vi.mock('../gmail-api-client.js', () => {
  return {
    GmailApiClient: vi.fn()
  };
});

describe('GmailStorageProvider', () => {
  let oauth2Client: OAuth2Client;
  let mockGmailApiClient: any;
  let mockOAuthService: GmailOAuthService;
  let onTokenUpdate: (token: string) => Promise<void>;

  beforeEach(() => {
    oauth2Client = {
      setCredentials: vi.fn(),
      getAccessToken: vi.fn()
    } as unknown as OAuth2Client;

    mockGmailApiClient = {
      searchMessages: vi.fn(),
      searchMessagesLimited: vi.fn(),
      searchMessagesAll: vi.fn(),
      getMessage: vi.fn().mockResolvedValue({ payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }] } }),
      getFirstAttachment: vi.fn(),
      archiveMessage: vi.fn()
    };

    (GmailApiClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
      return mockGmailApiClient;
    });

    mockOAuthService = {
      refreshAccessToken: vi.fn()
    } as unknown as GmailOAuthService;

    onTokenUpdate = vi.fn().mockResolvedValue(undefined);

    vi.clearAllMocks();
  });

  describe('download', () => {
    it('reproduces a repeated master download when an archived message remains unread', async () => {
      const provider = new GmailStorageProvider({ oauth2Client, accessToken: 'test', oauthService: mockOAuthService, onTokenUpdate });
      const labels = new Set(['INBOX', 'UNREAD']);
      mockGmailApiClient.searchMessages.mockImplementation(async (query: string) => {
        if (query.includes('in:inbox') && !labels.has('INBOX')) return [];
        return query.includes('is:unread') && labels.has('UNREAD') ? ['same'] : [];
      });
      mockGmailApiClient.archiveMessage.mockImplementation(async () => { labels.delete('INBOX'); });
      mockGmailApiClient.markAsRead = vi.fn(async () => { labels.delete('UNREAD'); });
      mockGmailApiClient.getFirstAttachment.mockResolvedValue({ filename: 'items.csv', buffer: Buffer.from('csv') });
      await provider.download('Items');
      expect(labels.has('INBOX')).toBe(false);
      await provider.download('Items');
      expect(mockGmailApiClient.getFirstAttachment.mock.calls).toEqual([['same'], ['same']]);
    });

    it('continues beyond reserved work-instruction messages before downloading CSV', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        subjectPattern: 'CSV Import',
        oauthService: mockOAuthService,
        onTokenUpdate,
      });
      const ownedIds = Array.from({ length: 10 }, (_, index) => `owned-${index}`);
      const validId = 'csv-valid';
      mockGmailApiClient.searchMessages.mockResolvedValueOnce(ownedIds);
      mockGmailApiClient.searchMessagesAll.mockResolvedValueOnce([...ownedIds, validId]);
      mockGmailApiClient.getMessage.mockImplementation((messageId: string) => Promise.resolve({
        id: messageId,
        threadId: messageId,
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, {
            name: 'Subject',
            value: messageId === validId ? 'CSV Import' : '[Kakou-Dandori-photo] current row',
          }],
          parts: [],
        },
      }));
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce({
        buffer: Buffer.from('csv'),
        filename: 'work.csv',
      });
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      await expect(provider.download('CSV Import')).resolves.toEqual(Buffer.from('csv'));
      expect(mockGmailApiClient.searchMessagesAll).toHaveBeenCalledTimes(1);
      expect(mockGmailApiClient.getFirstAttachment).toHaveBeenCalledWith(validId);
      expect(mockGmailApiClient.archiveMessage).toHaveBeenCalledWith(validId);
    });

    it('rejects a reserved CSV subject before searching Gmail', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      await expect(provider.download('ASM')).rejects.toMatchObject({
        statusCode: 400,
        code: 'GMAIL_SUBJECT_PATTERN_RESERVED'
      });
      expect(mockGmailApiClient.searchMessages).not.toHaveBeenCalled();
      expect(mockGmailApiClient.getFirstAttachment).not.toHaveBeenCalled();
      expect(mockGmailApiClient.archiveMessage).not.toHaveBeenCalled();
    });

    it.each(['[ItemlistRaspi-photo] 2', '[Procedure-material] DFD1', 'ProcedureMaterial', 'ProcedureMaterial 1', 'ProcedureMaterial\t1'])('skips dedicated mail %s before other ingestion', async (ownedSubject) => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        subjectPattern: 'CSV Import',
        oauthService: mockOAuthService,
        onTokenUpdate,
      });
      mockGmailApiClient.searchMessages.mockResolvedValueOnce(['inventory-message']);
      mockGmailApiClient.searchMessagesAll.mockResolvedValueOnce(['inventory-message', 'csv-message']);
      mockGmailApiClient.getMessage.mockImplementation((messageId: string) => Promise.resolve({
        id: messageId,
        threadId: messageId,
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, {
            name: 'Subject',
            value: messageId === 'inventory-message' ? ownedSubject : 'CSV Import',
          }],
          parts: [],
        },
      }));
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce({ buffer: Buffer.from('csv'), filename: 'items.csv' });
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      await expect(provider.download('CSV Import')).resolves.toEqual(Buffer.from('csv'));
      expect(mockGmailApiClient.getFirstAttachment).toHaveBeenCalledWith('csv-message');
      expect(mockGmailApiClient.getFirstAttachment).not.toHaveBeenCalledWith('inventory-message');
    });

    it('should download file from Gmail using subject pattern', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        subjectPattern: 'CSV Import',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockAttachment = {
        buffer: Buffer.from('test csv data'),
        filename: 'employees.csv'
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      const result = await provider.download('CSV Import');

      expect(result).toBeInstanceOf(Buffer);
      expect(result.toString()).toBe('test csv data');
      expect(mockGmailApiClient.searchMessages).toHaveBeenCalledWith(
        expect.stringContaining('subject:"CSV Import"')
      );
      expect(mockGmailApiClient.getFirstAttachment).toHaveBeenCalledWith('msg1');
      expect(mockGmailApiClient.archiveMessage).toHaveBeenCalledWith('msg1');
    });

    it('should use path parameter as subject pattern when provided', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockAttachment = {
        buffer: Buffer.from('test data'),
        filename: 'test.csv'
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      await provider.download('Employees CSV');

      expect(mockGmailApiClient.searchMessages).toHaveBeenCalledWith(
        expect.stringContaining('subject:"Employees CSV"')
      );
    });

    it('should include fromEmail in search query when provided', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        subjectPattern: 'CSV Import',
        fromEmail: 'sender@example.com',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockAttachment = {
        buffer: Buffer.from('test data'),
        filename: 'test.csv'
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      await provider.download('CSV Import');

      expect(mockGmailApiClient.searchMessages).toHaveBeenCalledWith(
        expect.stringContaining('from:sender@example.com')
      );
    });

    it('should throw error when no messages found', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      mockGmailApiClient.searchMessages.mockResolvedValueOnce([]);

      await expect(provider.download('NonExistent')).rejects.toThrow(
        'No messages found matching query'
      );
    });

    it('should throw error when no attachment found', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(null);

      await expect(provider.download('CSV Import')).rejects.toThrow(
        'No attachment found in message'
      );
    });

    it('should refresh token and retry on 401 error', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'expired-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockAttachment = {
        buffer: Buffer.from('test data'),
        filename: 'test.csv'
      };

      // 最初の呼び出しで401エラー
      const authError = new Error('Unauthorized');
      (authError as any).status = 401;
      mockGmailApiClient.searchMessages.mockRejectedValueOnce(authError);

      // トークンリフレッシュ
      mockOAuthService.refreshAccessToken = vi.fn().mockResolvedValueOnce({
        accessToken: 'new-access-token',
        refreshToken: 'test-refresh-token',
        expiresIn: 3600,
        tokenType: 'Bearer'
      });

      // リトライ後に成功
      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);
      mockGmailApiClient.archiveMessage.mockResolvedValueOnce(undefined);

      const result = await provider.download('CSV Import');

      expect(result).toBeInstanceOf(Buffer);
      expect(mockOAuthService.refreshAccessToken).toHaveBeenCalledWith('test-refresh-token');
      expect(onTokenUpdate).toHaveBeenCalledWith('new-access-token');
    });

    it('should continue even if archive fails', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockAttachment = {
        buffer: Buffer.from('test data'),
        filename: 'test.csv'
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);
      mockGmailApiClient.archiveMessage.mockRejectedValueOnce(new Error('Archive failed'));

      const result = await provider.download('CSV Import');

      expect(result).toBeInstanceOf(Buffer);
      expect(result.toString()).toBe('test data');
    });
  });

  describe('list', () => {
    it('should list messages as FileInfo array', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1', 'msg2'];
      const mockMessage1 = {
        id: 'msg1',
        threadId: 'thread1',
        labelIds: ['INBOX'],
        snippet: 'Test message 1',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' },
            { name: 'Subject', value: 'CSV Import 1' },
            { name: 'Date', value: 'Mon, 29 Dec 2025 12:00:00 +0900' }
          ]
        }
      };
      const mockMessage2 = {
        id: 'msg2',
        threadId: 'thread2',
        labelIds: ['INBOX'],
        snippet: 'Test message 2',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' },
            { name: 'Subject', value: 'CSV Import 2' },
            { name: 'Date', value: 'Mon, 29 Dec 2025 13:00:00 +0900' }
          ]
        }
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage1);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage2);

      const result = await provider.list('CSV Import');

      expect(result).toHaveLength(2);
      expect(result[0].path).toBe('CSV Import 1');
      expect(result[1].path).toBe('CSV Import 2');
      expect(result[0].modifiedAt).toBeInstanceOf(Date);
    });

    it('should handle message get errors gracefully', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1', 'msg2'];
      const mockMessage1 = {
        id: 'msg1',
        threadId: 'thread1',
        labelIds: ['INBOX'],
        snippet: 'Test message 1',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' },
            { name: 'Subject', value: 'CSV Import 1' }
          ]
        }
      };

      mockGmailApiClient.searchMessages.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage1);
      mockGmailApiClient.getMessage.mockRejectedValueOnce(new Error('Message not found'));

      const result = await provider.list('CSV Import');

      expect(result).toHaveLength(1);
      expect(result[0].path).toBe('CSV Import 1');
    });
  });

  describe('upload', () => {
    it('should throw error (Gmail is read-only)', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      await expect(provider.upload(Buffer.from('test'), 'test.csv')).rejects.toThrow(
        'GmailStorageProvider does not support upload'
      );
    });
  });

  describe('delete', () => {
    it('should throw error (Gmail is read-only)', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      await expect(provider.delete('test.csv')).rejects.toThrow(
        'GmailStorageProvider does not support delete'
      );
    });
  });

  describe('downloadAllWithMetadata', () => {
    it('should use searchMessagesLimited with default max 10', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(['m1', 'm2']);
      mockGmailApiClient.getMessage.mockResolvedValue({
        id: 'm1',
        threadId: 't1',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'subject-1' }],
          parts: []
        }
      });
      mockGmailApiClient.getFirstAttachment.mockResolvedValue({
        buffer: Buffer.from('csv'),
        filename: 'file.csv'
      });

      const result = await provider.downloadAllWithMetadata('CSV Import');

      expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledWith(
        expect.stringContaining('subject:"CSV Import"'),
        10
      );
      expect(result).toHaveLength(2);
      expect(result[0].messageId).toBe('m1');
      expect(result[1].messageId).toBe('m2');
    });

    it('should honor GMAIL_MAX_MESSAGES_PER_BATCH env value', async () => {
      const previous = process.env.GMAIL_MAX_MESSAGES_PER_BATCH;
      try {
        AdaptiveRateController.resetInstance();
        process.env.GMAIL_MAX_MESSAGES_PER_BATCH = '12';

        const provider = new GmailStorageProvider({
          oauth2Client,
          accessToken: 'test-access-token',
          refreshToken: 'test-refresh-token',
          oauthService: mockOAuthService,
          onTokenUpdate
        });

        mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce([]);

        await expect(provider.downloadAllWithMetadata('CSV Import')).rejects.toThrow(
          'No messages found matching query'
        );

        expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledWith(
          expect.any(String),
          12
        );
      } finally {
        AdaptiveRateController.resetInstance();
        if (previous === undefined) {
          delete process.env.GMAIL_MAX_MESSAGES_PER_BATCH;
        } else {
          process.env.GMAIL_MAX_MESSAGES_PER_BATCH = previous;
        }
      }
    });
  });

  describe('downloadAllBySubjectPatterns', () => {
    it('fails closed before unified mailbox search when a stored pattern is reserved', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      await expect(
        provider.downloadAllBySubjectPatterns(['FKOBAINO', 'ASM'])
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'GMAIL_SUBJECT_PATTERN_RESERVED'
      });
      expect(mockGmailApiClient.searchMessagesLimited).not.toHaveBeenCalled();
    });

    it('should fetch messages with OR condition and group by pattern', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1', 'msg2', 'msg3'];
      const mockMessage1 = {
        id: 'msg1',
        threadId: 't1',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern1' }],
          parts: []
        }
      };
      const mockMessage2 = {
        id: 'msg2',
        threadId: 't2',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern2' }],
          parts: []
        }
      };
      const mockMessage3 = {
        id: 'msg3',
        threadId: 't3',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern1' }],
          parts: []
        }
      };

      const mockAttachment1 = { buffer: Buffer.from('csv1'), filename: 'file1.csv' };
      const mockAttachment2 = { buffer: Buffer.from('csv2'), filename: 'file2.csv' };
      const mockAttachment3 = { buffer: Buffer.from('csv3'), filename: 'file3.csv' };

      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage1);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage2);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage3);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment1);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment2);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment3);

      const result = await provider.downloadAllBySubjectPatterns(['Pattern1', 'Pattern2']);

      // OR条件で1回だけsearchMessagesLimitedが呼ばれることを確認
      expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledTimes(1);
      expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledWith(
        expect.stringContaining('subject:"Pattern1"'),
        expect.any(Number)
      );
      expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledWith(
        expect.stringContaining('OR'),
        expect.any(Number)
      );

      // パターンごとにグループ化されていることを確認
      expect(result).toHaveProperty('Pattern1');
      expect(result).toHaveProperty('Pattern2');
      expect(result.Pattern1).toHaveLength(2); // msg1とmsg3
      expect(result.Pattern2).toHaveLength(1); // msg2
      expect(result.Pattern1[0].messageId).toBe('msg1');
      expect(result.Pattern1[1].messageId).toBe('msg3');
      expect(result.Pattern2[0].messageId).toBe('msg2');
    });

    it('should handle empty subject patterns', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const result = await provider.downloadAllBySubjectPatterns([]);

      expect(result).toEqual({});
      expect(mockGmailApiClient.searchMessagesLimited).not.toHaveBeenCalled();
    });

    it('should throw NoMatchingMessageError when no messages found', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce([]);

      await expect(
        provider.downloadAllBySubjectPatterns(['Pattern1'])
      ).rejects.toThrow('No messages found matching query');
    });

    it('should use AdaptiveRateController for batch size and delay', async () => {
      const previous = process.env.GMAIL_MAX_MESSAGES_PER_BATCH;
      try {
        AdaptiveRateController.resetInstance();
        process.env.GMAIL_MAX_MESSAGES_PER_BATCH = '15';

        const provider = new GmailStorageProvider({
          oauth2Client,
          accessToken: 'test-access-token',
          refreshToken: 'test-refresh-token',
          oauthService: mockOAuthService,
          onTokenUpdate
        });

        const mockMessageIds = ['msg1'];
        const mockMessage = {
          id: 'msg1',
          threadId: 't1',
          labelIds: ['UNREAD'],
          snippet: '',
          payload: {
            headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern1' }],
            parts: []
          }
        };
        const mockAttachment = { buffer: Buffer.from('csv'), filename: 'file.csv' };

        mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(mockMessageIds);
        mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage);
        mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);

        await provider.downloadAllBySubjectPatterns(['Pattern1']);

        // AdaptiveRateControllerのgetBatchSize()が使用されることを確認
        expect(mockGmailApiClient.searchMessagesLimited).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(Number)
        );
      } finally {
        AdaptiveRateController.resetInstance();
        if (previous === undefined) {
          delete process.env.GMAIL_MAX_MESSAGES_PER_BATCH;
        } else {
          process.env.GMAIL_MAX_MESSAGES_PER_BATCH = previous;
        }
      }
    });

    it('should record success in AdaptiveRateController on success', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1'];
      const mockMessage = {
        id: 'msg1',
        threadId: 't1',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern1' }],
          parts: []
        }
      };
      const mockAttachment = { buffer: Buffer.from('csv'), filename: 'file.csv' };

      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment);

      const controller = AdaptiveRateController.getInstance();
      const initialBatch = controller.getBatchSize();

      await provider.downloadAllBySubjectPatterns(['Pattern1']);

      // recordSuccess()が呼ばれ、バッチサイズが増加または維持されることを確認
      const afterBatch = controller.getBatchSize();
      expect(afterBatch).toBeGreaterThanOrEqual(initialBatch);
    });

    it('should skip messages that do not match any pattern', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        oauthService: mockOAuthService,
        onTokenUpdate
      });

      const mockMessageIds = ['msg1', 'msg2'];
      const mockMessage1 = {
        id: 'msg1',
        threadId: 't1',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'CSV Import Pattern1' }],
          parts: []
        }
      };
      const mockMessage2 = {
        id: 'msg2',
        threadId: 't2',
        labelIds: ['UNREAD'],
        snippet: '',
        payload: {
          headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'Unmatched Subject' }],
          parts: []
        }
      };

      const mockAttachment1 = { buffer: Buffer.from('csv1'), filename: 'file1.csv' };

      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(mockMessageIds);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage1);
      mockGmailApiClient.getMessage.mockResolvedValueOnce(mockMessage2);
      mockGmailApiClient.getFirstAttachment.mockResolvedValueOnce(mockAttachment1);

      const result = await provider.downloadAllBySubjectPatterns(['Pattern1']);

      // マッチしないメッセージはスキップされる
      expect(result.Pattern1).toHaveLength(1);
      expect(result.Pattern1[0].messageId).toBe('msg1');
    });

    it('orders unified subject batches by Gmail received time and carries metadata', async () => {
      const provider = new GmailStorageProvider({
        oauth2Client,
        accessToken: 'test-access-token',
        oauthService: mockOAuthService,
        onTokenUpdate,
      });
      const message = (id: string, internalDateMs: number) => ({
        id,
        threadId: `thread-${id}`,
        labelIds: ['UNREAD'],
        snippet: '',
        internalDateMs,
        payload: { headers: [{ name: 'From', value: 'sender@thkintechs.co.jp' }, { name: 'Authentication-Results', value: 'mx.google.com; spf=pass; dkim=pass; dmarc=pass' }, { name: 'Subject', value: 'scawSTFUTEKIGO' }], parts: [] },
      });
      mockGmailApiClient.searchMessagesLimited.mockResolvedValueOnce(['new', 'old']);
      mockGmailApiClient.getMessage
        .mockResolvedValueOnce(message('new', 2_000))
        .mockResolvedValueOnce(message('old', 1_000));
      mockGmailApiClient.getFirstAttachment
        .mockResolvedValueOnce({ buffer: Buffer.from('old'), filename: 'old.csv' })
        .mockResolvedValueOnce({ buffer: Buffer.from('new'), filename: 'new.csv' });

      const result = await provider.downloadAllBySubjectPatterns(['scawSTFUTEKIGO']);
      expect(result.scawSTFUTEKIGO.map((item) => item.messageId)).toEqual(['old', 'new']);
      expect(result.scawSTFUTEKIGO.map((item) => item.receivedAt?.getTime())).toEqual([1_000, 2_000]);
    });
  });
});
