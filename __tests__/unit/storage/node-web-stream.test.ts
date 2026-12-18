// @vitest-environment node
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { nodeToWebStream } from '@withwiz/toolkit/core/storage/node-web-stream';

describe('nodeToWebStream', () => {
  it('원본을 끝까지 그대로 옮긴다', async () => {
    const source = Readable.from([Buffer.from('가나'), Buffer.from('다')]);
    expect(await new Response(nodeToWebStream(source)).text()).toBe('가나다');
  });

  it('읽던 중 취소하면 원본을 닫고 잡히지 않는 예외를 내지 않는다', async () => {
    const uncaught = vi.fn();
    process.on('uncaughtException', uncaught);
    try {
      const source = new Readable({
        read() {
          setImmediate(() => this.push(Buffer.alloc(64 * 1024, 1)));
        },
      });
      const reader = nodeToWebStream(source).getReader();
      await reader.read();
      // 원본 버퍼에 조각이 쌓인 뒤 취소해야 Readable.toWeb 의 예외가 재현된다(바로 취소하면 나지 않는다)
      await new Promise((resolve) => setTimeout(resolve, 30));
      reader.read().catch(() => {});
      await reader.cancel(new Error('aborted'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(source.destroyed).toBe(true);
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.off('uncaughtException', uncaught);
    }
  });

  it('원본이 오류를 내면 웹 스트림도 오류로 끝난다', async () => {
    const source = new Readable({
      read() {
        this.destroy(new Error('boom'));
      },
    });
    await expect(new Response(nodeToWebStream(source)).arrayBuffer()).rejects.toThrow('boom');
  });
});
