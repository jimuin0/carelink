/**
 * Slack interactivity エンドポイント（Phase 7b）
 *
 * Block Kit のボタン・select 等が押されると Slack がここに POST する。
 * Slack 公式の Interactivity & Shortcuts → Request URL に
 *   https://carelink-jp.com/api/slack/interactions
 * を設定する必要がある。
 *
 * 動作:
 *  1. SLACK_SIGNING_SECRET で署名検証（必須、5分以内の timestamp）
 *  2. body は application/x-www-form-urlencoded で `payload=<JSON>` 形式
 *  3. payload.actions[0].action_id でルーティング
 *  4. 各アクション handler を呼び出し
 *  5. 3 秒以内に 200 OK を返さないと Slack 側でエラー扱い → 即時 ack 推奨
 *
 * 新しいアクションを追加するには下記 ACTION_HANDLERS マップにエントリを追加。
 */

import { NextResponse } from 'next/server';
import { verifySlackRequest } from '@/lib/slack-verify';
import { safeCaptureException } from '@/lib/safe';
import { runAfterResponse } from '@/lib/after-response';
import { alertCaughtError } from '@/lib/alert';
import { serverError } from '@/lib/with-route';
import { createServiceRoleClient } from '@/lib/supabase-server';
import { INQUIRY_RESOLVE_ACTION_ID, resolveInquiryFromSlack, notifyResolveFailure } from '@/lib/inquiry-slack-actions';

export const dynamic = 'force-dynamic';

interface SlackAction {
  type: string;
  action_id: string;
  value?: string;
  block_id?: string;
}

interface SlackInteractionPayload {
  type: string;
  user?: { id: string; name: string };
  team?: { id: string; domain: string };
  channel?: { id: string; name: string };
  message?: { ts: string; thread_ts?: string; blocks?: unknown[] };
  actions?: SlackAction[];
  response_url?: string;
  trigger_id?: string;
}

type ActionHandler = (payload: SlackInteractionPayload, action: SlackAction) => Promise<void>;

// アクション ID → handler のマッピング
// 新しいボタンを追加する時は buttonElement(text, 'action_id_here', ...) と
// ここに 'action_id_here': async (payload, action) => {...} を追加するだけ
const ACTION_HANDLERS: Record<string, ActionHandler> = {
  // 未完了の問い合わせを解決済みにする（押した人が運営管理者か inquiry-slack-actions.ts で確かめる）
  [INQUIRY_RESOLVE_ACTION_ID]: async (payload, action) => {
    try {
      await resolveInquiryFromSlack(createServiceRoleClient(), payload, action.value);
    } catch (e) {
      // 処理を始める前の失敗（DB に繋げない等）でも、押した本人には失敗を返す（Codex 指摘 SLACK-14）
      await notifyResolveFailure(payload);
      throw e;
    }
  },
};

export async function POST(request: Request) {
  try {
    // 1. 署名検証用に raw body を取得
    const rawBody = await request.text();
    const signature = request.headers.get('x-slack-signature');
    const timestamp = request.headers.get('x-slack-request-timestamp');

    const verifyResult = verifySlackRequest({ signature, timestamp, rawBody });
    if (!verifyResult.valid) {
      return NextResponse.json(
        { error: 'unauthorized', reason: verifyResult.reason },
        { status: 401 }
      );
    }

    // 2. urlencoded payload を parse
    const params = new URLSearchParams(rawBody);
    const payloadRaw = params.get('payload');
    if (!payloadRaw) {
      return NextResponse.json({ error: 'no_payload' }, { status: 400 });
    }

    let payload: SlackInteractionPayload;
    try {
      payload = JSON.parse(payloadRaw);
    } catch {
      return NextResponse.json({ error: 'invalid_payload_json' }, { status: 400 });
    }

    // 3. アクションごとに handler を起動（fire-and-forget で 3 秒制限内に ack）
    if (payload.actions && payload.actions.length > 0) {
      const action = payload.actions[0];
      // 自前のキーだけを引く（'constructor' 等で Object.prototype のメソッドを呼ばないため）。
      const handler = Object.hasOwn(ACTION_HANDLERS, action.action_id) ? ACTION_HANDLERS[action.action_id] : undefined;
      if (handler) {
        // 結果は気にせず即 ack 返却
        runAfterResponse(async () => {
          try {
            await handler(payload, action);
          } catch (e) {
            safeCaptureException(e, `slack-action:${action.action_id}`);
            alertCaughtError(`slack-action:${action.action_id}`, e, '/api/slack/interactions');
          }
        });
      }
      // handler 未登録は無視（404 を返すと Slack 側にエラー表示されるため 200 ack）
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    return serverError('slack-interactions', e, '/api/slack/interactions', 'internal');
  }
}
