/**
 * 応答が来ない処理を打ち切って次へ進むための待ち時間の上限。
 * 元の処理そのものは止められないが、呼び出し側は上限を過ぎたら例外として扱い、後ろの処理と記録を続けられる。
 */
export class DeadlineExceeded extends Error {
  constructor(label: string) {
    super(`deadline_exceeded:${label}`);
  }
}

export function withDeadline<T>(work: PromiseLike<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineExceeded(label)), ms);
  });
  return Promise.race([Promise.resolve(work), timeout]).finally(() => clearTimeout(timer));
}
