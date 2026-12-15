/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { DeadlineExceeded, withDeadline } from '@/lib/deadline';

test('上限内に終われば結果を返す', async () => {
  await expect(withDeadline(Promise.resolve(1), 1000, 'x')).resolves.toBe(1);
});

test('上限を過ぎたら DeadlineExceeded', async () => {
  jest.useFakeTimers();
  const p = withDeadline(new Promise(() => {}), 50, 'slow');
  jest.advanceTimersByTime(50);
  await expect(p).rejects.toThrow(DeadlineExceeded);
  await expect(p).rejects.toThrow('deadline_exceeded:slow');
  jest.useRealTimers();
});

test('元の処理の失敗はそのまま返す', async () => {
  await expect(withDeadline(Promise.reject(new Error('boom')), 1000, 'x')).rejects.toThrow('boom');
});
