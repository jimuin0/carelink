/**
 * 管理画面内AIサポート
 * POST /api/admin/ai-support
 * 管理者の操作質問に Claude が回答
 */

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseAuthClient } from '@/lib/supabase-server-auth';
import Anthropic from '@anthropic-ai/sdk';
import { checkRateLimit } from '@/lib/rate-limit';
import { claudeReplyText, createClaudeMessage } from '@/lib/claude-model';
import { getClientIp } from '@/lib/client-ip';
import { z } from 'zod';
import { checkCsrf } from '@/lib/csrf';
import { serverError, authUnavailable } from '@/lib/with-route';
import { verifyAuthUser } from '@/lib/auth-verification';
import { offeredPlanLabels, unofferedFeatureNotice } from '@/lib/feature-toggles';
import { isAiEnabled } from '@/lib/integration-availability';
import { checkChatLimit, chatDailyLimit, CHAT_DAILY_WINDOW_MS } from '@/lib/chat-rate-limit';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const schema = z.object({
  message: z.string().min(1).max(1000),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(2000),
  })).max(10).optional(),
});

const SYSTEM_PROMPT = `あなたはCareLink（鍼灸・整体・マッサージサロン予約サービス）の管理画面サポートAIです。
施設オーナーや管理者からの質問に、簡潔・親切に日本語で回答してください。

対応可能な質問:
- 管理画面の操作方法（予約管理、スタッフ設定、メニュー追加など）
- 集客・口コミ改善のアドバイス
- 施術記録・治療計画の活用方法
${offeredPlanLabels().map((label) => `- ${label}の設定方法\n`).join('')}- CareLink の各機能の説明

回答は簡潔に（最大300字程度）。操作手順は番号付きリストで。
専門的すぎる法律・医療アドバイスは「専門家にご相談ください」と伝えること。
${unofferedFeatureNotice()}`;

async function checkSupportAccess(): Promise<NextResponse | null> {
  try {
    const supabase = await createServerSupabaseAuthClient();
    const verification = await verifyAuthUser(supabase.auth);
    if (verification.state === 'unavailable') return authUnavailable('admin-ai-support-access', '/api/admin/ai-support');
    const user = verification.state === 'verified' ? verification.user : null;
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // 施設管理者のみ
    const { data: mem, error: membershipError } = await supabase
      .from('facility_members')
      .select('role')
      .eq('user_id', user.id)
      .in('role', ['owner', 'admin'])
      .limit(1)
      .maybeSingle();
    if (membershipError) return authUnavailable('admin-ai-support-access', '/api/admin/ai-support');
    if (!mem) return NextResponse.json({ error: '権限がありません' }, { status: 403 });
    return null;
  } catch {
    return authUnavailable('admin-ai-support-access', '/api/admin/ai-support');
  }
}

export async function POST(request: NextRequest) {
  const csrfError = checkCsrf(request);
  if (csrfError) return csrfError;
  const ip = getClientIp(request);
  if (await checkRateLimit(null, ip, 20, 60_000, 'ai-support')) {
    return NextResponse.json({ error: 'リクエストが多すぎます' }, { status: 429 });
  }

  const accessError = await checkSupportAccess();
  if (accessError) return accessError;

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'リクエストが不正です' }, { status: 400 });

  // Wrap the final user message in XML delimiters and strip angle brackets
  // from all user turns so injected instructions cannot escape the message boundary.
  const safeHistory = (parsed.data.history ?? []).map((m) =>
    m.role === 'user'
      ? { ...m, content: `<message>${m.content.replace(/[<>]/g, '')}</message>` }
      : m
  );
  const safeMessage = `<message>${parsed.data.message.replace(/[<>]/g, '')}</message>`;
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
    ...safeHistory,
    { role: 'user', content: safeMessage },
  ];

  // 未設定の連携は「使えない」と返す（呼ぶたびに 500＋通知を出さない）。外部 API の費用は
  // /api/chat と同じ 24 時間の共有上限（AI_CHAT_DAILY_REQUEST_LIMIT）で抑える（中 A7）。
  const dailyLimit = chatDailyLimit(process.env.AI_CHAT_DAILY_REQUEST_LIMIT);
  if (!isAiEnabled() || dailyLimit === null) {
    return NextResponse.json({ error: 'AIサービスは現在利用できません。' }, { status: 503 });
  }
  const daily = await checkChatLimit('chat-daily:global', dailyLimit, CHAT_DAILY_WINDOW_MS);
  if (daily === 'unavailable') return NextResponse.json({ error: 'AIの利用状況を確認できません。時間をおいて再試行してください。' }, { status: 503 });
  if (daily === 'limited') return NextResponse.json({ code: 'CHAT_GLOBAL_QUOTA_LIMIT', error: 'AIの24時間の利用上限に達しました。時間をおいて再試行してください。' }, { status: 429 });

  try {
    const { message } = await createClaudeMessage(client, {
      // 思考の分を含む上限。返答の長さは指示文（最大300字程度）で決まる。
      max_tokens: 2048,
      output_config: { effort: 'low' },
      system: SYSTEM_PROMPT,
      messages,
    });

    return NextResponse.json({ reply: claudeReplyText(message) });
  } catch (e) {
    return serverError('admin-ai-support-post', e, '/api/admin/ai-support', 'AI処理に失敗しました');
  }
}
