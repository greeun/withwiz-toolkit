/**
 * Node Readable 을 응답 본문으로 쓸 웹 스트림으로 바꾼다.
 *
 * Node 의 Readable.toWeb 과 그것을 쓰는 AWS SDK 의 transformToWebStream 은 원본의 'data' 이벤트로
 * 밀어 넣는 방식이라, 받는 쪽이 내려받기를 끊어 응답이 취소된 뒤에도 남은 조각을 넣으려다
 * "Invalid state: Controller is already closed" 를 잡히지 않는 예외로 던질 수 있다.
 * 여기서는 받는 쪽이 요청할 때만(pull) 한 조각씩 읽고, 취소되면 원본을 destroy 한다.
 */

import type { Readable } from 'node:stream';

export function nodeToWebStream(source: Readable): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
  let finished = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await iterator.next();
        if (finished) return; // 기다리는 사이 취소됐다
        if (done) {
          finished = true;
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        if (finished) return; // 취소하며 destroy 한 탓에 난 오류다
        finished = true;
        controller.error(error);
      }
    },
    cancel() {
      finished = true;
      source.destroy();
    },
  });
}
