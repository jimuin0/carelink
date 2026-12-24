import type Anthropic from '@anthropic-ai/sdk';

/**
 * 公開日が最新の正式版 Sonnet を自動で選ぶ（2026年12月24日 本人決定）。
 * ここに書くのは、一覧を読めないときと、新しいモデルが依頼を受け付けなかったときに使う予備。
 */
export const FALLBACK_CLAUDE_MODEL = 'claude-sonnet-5-6';

// 正式版だけ（日付付きは可）。試験版・派生版の名前には一致しない。
const RELEASED_SONNET = /^claude-sonnet-\d{1,2}(?:-\d{1,2})?(?:-\d{8})?$/;
const LIST_TTL_MS = 60 * 60 * 1000;
// 一覧を読めなかった直後の利用者まで、毎回待たせない。
const LIST_RETRY_MS = 60 * 1000;
const LIST_TIMEOUT_MS = 2_000;
// 依頼そのものが受け付けられなかった応答。課金されないので、予備のモデルで送り直してよい。
const NOT_ACCEPTED = new Set([400, 403, 404]);

let chosen = { id: FALLBACK_CLAUDE_MODEL, until: 0 };

/** 一覧の取得失敗で本来の処理を止めない。最後に選んだモデル（なければ予備）を返す。 */
export async function newestSonnet(client: Anthropic): Promise<string> {
  if (Date.now() < chosen.until) return chosen.id;
  try {
    const page = await client.models.list({ limit: 1000 },
      { timeout: LIST_TIMEOUT_MS, maxRetries: 0, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
    const newest = page.data
      // lifecycle は SDK の型にまだ無い。返ってきたときだけ、現役のものに絞る。
      .filter(model => RELEASED_SONNET.test(model.id) && ((model as { lifecycle?: unknown }).lifecycle ?? 'active') === 'active'
        && Number.isFinite(Date.parse(model.created_at)))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    chosen = { id: newest?.id ?? FALLBACK_CLAUDE_MODEL, until: Date.now() + LIST_TTL_MS };
  } catch {
    chosen = { id: chosen.id, until: Date.now() + LIST_RETRY_MS };
  }
  return chosen.id;
}

/**
 * 最新の Sonnet（pinned があればそのモデル）で1回だけ生成する。
 * モデルが依頼を受け付けなかった（400/403/404）ときに限り、予備のモデルで1回だけ送り直す。
 * それ以外の失敗は、受け付け済みで課金された可能性があるため送り直さない。
 */
export async function createClaudeMessage(
  client: Anthropic,
  request: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>,
  { pinned, signal }: { pinned?: string; signal?: AbortSignal } = {},
): Promise<{ message: Anthropic.Message; model: string }> {
  const model = pinned || await newestSonnet(client);
  const send = async (id: string) => ({ message: await client.messages.create({ ...request, model: id }, { signal }), model: id });
  try {
    return await send(model);
  } catch (error) {
    const status = (error as { status?: unknown } | null)?.status;
    if (model === FALLBACK_CLAUDE_MODEL || typeof status !== 'number' || !NOT_ACCEPTED.has(status)) throw error;
    // モデル名と状態だけを残す（提供元の文言には利用者の入力が含まれ得る）。
    console.warn('[claude-model] model_not_accepted', { model, status, fallback: FALLBACK_CLAUDE_MODEL });
    const result = await send(FALLBACK_CLAUDE_MODEL);
    // 予備で通ったときだけ、原因はモデル側とみなして以後も予備を使う（入力が原因の 400 で切り替えない）。
    if (!pinned) chosen = { id: FALLBACK_CLAUDE_MODEL, until: Date.now() + LIST_TTL_MS };
    return result;
  }
}

/** 答えは最後の text ブロック（先頭は思考のことがある）。途中で切れた・断られた答えは使わない。 */
export function claudeReplyText(message: Anthropic.Message): string {
  if (message.stop_reason !== 'end_turn') throw new Error('AI reply was not completed');
  return message.content.findLast(block => block.type === 'text')?.text ?? '';
}
