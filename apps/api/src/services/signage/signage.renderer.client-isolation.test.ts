import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignageRenderStorage } from '../../lib/signage-render-storage.js';
import { SignageRenderer } from './signage.renderer.js';

describe('SignageRenderer client rendering isolation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps a failed client image and continues with later clients', async () => {
    const signageService = {
      listSignageRenderClientDeviceIds: vi.fn().mockResolvedValue(['failed-device-id', 'next-device-id']),
      getContent: vi.fn(({ clientDeviceId }: { clientDeviceId: string }) => ({ clientDeviceId })),
    };
    const renderer = new SignageRenderer(signageService as never);
    const renderContent = vi.spyOn(
      renderer as unknown as { renderContent(content: { clientDeviceId: string }): Promise<Buffer> },
      'renderContent',
    ).mockImplementation(async ({ clientDeviceId }) => {
      if (clientDeviceId === 'failed-device-id') throw new Error('render failed');
      return Buffer.from('new image');
    });
    const saveRenderedImage = vi.spyOn(SignageRenderStorage, 'saveRenderedImageForClient')
      .mockResolvedValue({ filename: 'current-next.jpg', filePath: '/render/current-next.jpg' });

    const result = await renderer.renderCurrentContent();

    expect(renderContent).toHaveBeenCalledTimes(2);
    expect(signageService.getContent).toHaveBeenNthCalledWith(1, { clientDeviceId: 'failed-device-id' });
    expect(signageService.getContent).toHaveBeenNthCalledWith(2, { clientDeviceId: 'next-device-id' });
    expect(saveRenderedImage).toHaveBeenCalledOnce();
    expect(saveRenderedImage).toHaveBeenCalledWith(Buffer.from('new image'), 'next-device-id');
    expect(result).toMatchObject({ filename: 'current-next.jpg', clientKeysRendered: 1 });
  });

  it('reports failure when every client render fails without saving an image', async () => {
    const signageService = {
      listSignageRenderClientDeviceIds: vi.fn().mockResolvedValue(['failed-device-id']),
      getContent: vi.fn().mockResolvedValue({ clientDeviceId: 'failed-device-id' }),
    };
    const renderer = new SignageRenderer(signageService as never);
    vi.spyOn(
      renderer as unknown as { renderContent(content: { clientDeviceId: string }): Promise<Buffer> },
      'renderContent',
    ).mockRejectedValue(new Error('render failed'));
    const saveRenderedImage = vi.spyOn(SignageRenderStorage, 'saveRenderedImageForClient');

    await expect(renderer.renderCurrentContent()).rejects.toThrow('All client signage images failed to render');
    expect(saveRenderedImage).not.toHaveBeenCalled();
  });

  it('draws an identical tools screen once per cycle and redraws it in the next cycle', async () => {
    const toolsByDevice: Record<string, Array<{ id: string; name: string }>> = {
      a: [],
      b: [],
      c: [{ id: 'tool-1', name: 'トルクレンチ' }],
      d: [],
    };
    const signageService = {
      listSignageRenderClientDeviceIds: vi.fn().mockResolvedValue(['a', 'b', 'c', 'd']),
      getContent: vi.fn(async ({ clientDeviceId }: { clientDeviceId: string }) => ({
        contentType: 'TOOLS',
        displayMode: 'SINGLE',
        tools: toolsByDevice[clientDeviceId],
      })),
    };
    const renderer = new SignageRenderer(signageService as never);
    const internals = renderer as unknown as {
      getClientSystemMetricsText(): Promise<string | null>;
      buildToolsScreenSvg(tools: unknown[], metricsText: string | null): Promise<string>;
    };
    vi.spyOn(internals, 'getClientSystemMetricsText')
      .mockResolvedValue('CPU 5%')
      .mockResolvedValueOnce('CPU 5%').mockResolvedValueOnce('CPU 5%').mockResolvedValueOnce('CPU 5%')
      // d だけ、描く間に指標が変わった
      .mockResolvedValueOnce('CPU 9%');
    const buildSvg = vi.spyOn(internals, 'buildToolsScreenSvg').mockImplementation(async (tools) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="${tools.length ? 'red' : 'blue'}"/></svg>`);
    const saved = new Map<string, Buffer>();
    vi.spyOn(SignageRenderStorage, 'saveRenderedImageForClient').mockImplementation(async (buffer, id) => {
      saved.set(id, buffer);
      return { filename: id, filePath: id };
    });

    await renderer.renderCurrentContent();

    expect(buildSvg).toHaveBeenCalledTimes(3);
    expect(buildSvg).toHaveBeenLastCalledWith([], 'CPU 9%');
    expect(saved.get('b')).toEqual(saved.get('a'));
    expect(saved.get('c')).not.toEqual(saved.get('a'));

    await renderer.renderCurrentContent();
    expect(buildSvg).toHaveBeenCalledTimes(5);
  });
});
