'use client';

import Link from 'next/link';

import { useCallback, useEffect, useRef, useState } from 'react';
import Toast from '@/components/Toast';
import LoadError from '@/components/admin/LoadError';
import NotificationReconciliation from '@/components/admin/NotificationReconciliation';
import { inquiryListResponse, type InquiryListRow } from '@/lib/admin-inquiry-list-contract';
import { UUID_REGEX } from '@/lib/constants';

type InquiryCursor = { createdAt: string | null; id: string };
type Contact = InquiryListRow;
type InquiryLoadError = 'unauthorized' | 'forbidden' | 'unavailable';
class InquiryAccessError extends Error {
  constructor(readonly reason: 'unauthorized' | 'forbidden') { super(reason); }
}
type ReplyStatus = {
  loading: boolean;
  failed: boolean;
  reply: null | {
    operationId: string;
    body: string;
    sentAt: string | null;
    retryable: boolean;
    recoveryAvailable?: boolean;
    abandonable?: boolean;
  };
};

const TICKET_STATUS_CONFIG = {
  open:        { label: '新着', className: 'bg-sky-100 text-sky-700' },
  in_progress: { label: '対応中', className: 'bg-amber-100 text-amber-700' },
  waiting:     { label: '返信待ち', className: 'bg-purple-100 text-purple-700' },
  resolved:    { label: '解決済み', className: 'bg-emerald-100 text-emerald-700' },
  closed:      { label: 'クローズ', className: 'bg-gray-100 text-gray-500' },
};

const PRIORITY_CONFIG = {
  low:    { label: '低', className: 'text-gray-500' },
  normal: { label: '通常', className: 'text-blue-500' },
  high:   { label: '高', className: 'text-amber-500' },
  urgent: { label: '緊急', className: 'text-red-600 font-bold' },
};

export default function AdminInquiriesPage() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [sendingSlackTest, setSendingSlackTest] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<InquiryLoadError | null>(null);
  const [nextCursor, setNextCursor] = useState<InquiryCursor | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('open');
  // Slack の返信のリンク（?id=受付番号）から開いたときは、その1件だけを表示する
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusIdRef = useRef<string | null>(null);
  const [focusReady, setFocusReady] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingNotes, setEditingNotes] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  // 返信本文（問い合わせIDごと）と送信中の対象。
  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [replyStates, setReplyStates] = useState<Record<string, ReplyStatus>>({});
  const [replyDraftLocked, setReplyDraftLocked] = useState<Record<string, boolean>>({});
  const [providerMessageIds, setProviderMessageIds] = useState<Record<string, string>>({});
  const [abandonConfirmed, setAbandonConfirmed] = useState<Record<string, boolean>>({});
  const replyOperationIds = useRef<Record<string, string>>({});
  const replyStatusSequences = useRef<Record<string, number>>({});
  const listRequestSequence = useRef(0);
  const activeListRequest = useRef<AbortController | null>(null);
  const statusFilterRef = useRef(statusFilter);
  const pageMounted = useRef(false);
  const replyStatusMounted = useRef(false);

  const beginListRequest = useCallback(() => {
    activeListRequest.current?.abort();
    const controller = new AbortController();
    const sequence = ++listRequestSequence.current;
    activeListRequest.current = controller;
    return { controller, sequence };
  }, []);

  const fetchPage = useCallback(async (cursor: InquiryCursor | null, signal: AbortSignal, filter: string) => {
    const params = new URLSearchParams({ status: focusIdRef.current ? 'all' : filter || 'all' });
    if (cursor) params.set('cursor', JSON.stringify(cursor));
    if (focusIdRef.current) params.set('id', focusIdRef.current);
    const response = await fetch(`/api/admin/inquiries?${params.toString()}`, { cache: 'no-store', signal });
    if (response.status === 401) throw new InquiryAccessError('unauthorized');
    if (response.status === 403) throw new InquiryAccessError('forbidden');
    if (!response.ok) throw new Error('問い合わせの読み込みに失敗しました');
    return inquiryListResponse.parse(await response.json());
  }, []);

  const load = useCallback(async () => {
    const { controller, sequence } = beginListRequest();
    setLoading(true);
    setLoadingMore(false);
    setLoadError(null);
    setNextCursor(null);
    try {
      const data = await fetchPage(null, controller.signal, statusFilterRef.current);
      if (sequence !== listRequestSequence.current) return;
      setContacts(data.contacts);
      setNextCursor(data.nextCursor);
    } catch (error) {
      if (sequence === listRequestSequence.current && !controller.signal.aborted) {
        setLoadError(error instanceof InquiryAccessError ? error.reason : 'unavailable');
      }
    } finally {
      if (sequence === listRequestSequence.current) {
        activeListRequest.current = null;
        setLoading(false);
      }
    }
  }, [beginListRequest, fetchPage]);

  const loadMore = async () => {
    if (!nextCursor || loading || loadingMore) return;
    const { controller, sequence } = beginListRequest();
    setLoadingMore(true);
    try {
      const data = await fetchPage(nextCursor, controller.signal, statusFilterRef.current);
      if (sequence !== listRequestSequence.current) return;
      setContacts((current) => [...current, ...data.contacts]);
      setNextCursor(data.nextCursor);
    } catch (error) {
      if (sequence === listRequestSequence.current && !controller.signal.aborted) {
        if (error instanceof InquiryAccessError) {
          setContacts([]);
          setNextCursor(null);
          setLoadError(error.reason);
        } else {
          setToast({ type: 'error', message: '続きの読み込みに失敗しました。再試行してください' });
        }
      }
    } finally {
      if (sequence === listRequestSequence.current) {
        activeListRequest.current = null;
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    // URL はブラウザでしか読めないので、描画の後に読む（サーバー描画との食い違いを作らない）
    void Promise.resolve().then(() => {
      if (!active) return;
      const requested = new URLSearchParams(window.location.search).get('id');
      if (requested && UUID_REGEX.test(requested)) {
        focusIdRef.current = requested;
        setFocusId(requested);
        setExpandedId(requested);
      }
      setFocusReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const clearFocus = () => {
    focusIdRef.current = null;
    setFocusId(null);
    window.history.replaceState(null, '', window.location.pathname);
    // 「すべて」の絞り込みに切り替えて読み直す（受付番号の指定を外しても、初期の「未対応」のまま残らないように・Codex 指摘 SLACK-16）
    statusFilterRef.current = '';
    if (statusFilter === '') void load(); else setStatusFilter('');
  };

  useEffect(() => {
    if (!focusReady) return undefined;
    let active = true;
    pageMounted.current = true;
    void Promise.resolve().then(() => {
      if (active) return load();
      return undefined;
    });
    return () => {
      active = false;
      pageMounted.current = false;
      listRequestSequence.current += 1;
      activeListRequest.current?.abort();
      activeListRequest.current = null;
    };
  }, [load, statusFilter, focusReady]);

  useEffect(() => {
    replyStatusMounted.current = true;
    const sequences = replyStatusSequences.current;
    return () => {
      replyStatusMounted.current = false;
      for (const id of Object.keys(sequences)) {
        sequences[id] += 1;
      }
    };
  }, []);

  const updateTicket = async (
    id: string,
    updates: Partial<Pick<Contact, 'ticket_status' | 'priority' | 'ticket_notes'>>
  ) => {
    if (savingId) return; // 二重送信ガード（select 連続変更による順不同 PATCH 競合を防止）
    setSavingId(id);
    try {
      const res = await fetch(`/api/admin/inquiries/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) {
        if (pageMounted.current) setToast({ type: 'error', message: '更新に失敗しました' });
        return;
      }
      if (!pageMounted.current) return;
      setToast({ type: 'success', message: '更新しました' });
      // 監査 A339: 1ページ目から読み直すと追加読み込みした行・展開中の行が消えるため、該当行だけ更新する。
      setContacts((current) => current.map((c) => (c.id === id ? { ...c, ...updates } : c)));
      if ('ticket_notes' in updates) {
        setEditingNotes((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    } catch {
      if (pageMounted.current) {
        setToast({ type: 'error', message: '更新に失敗しました。通信状況を確認して再試行してください' });
      }
    } finally {
      if (pageMounted.current) setSavingId(null);
    }
  };

  const loadReplyStatus = async (id: string) => {
    const sequence = (replyStatusSequences.current[id] ?? 0) + 1;
    replyStatusSequences.current[id] = sequence;
    setReplyStates((current) => ({
      ...current,
      [id]: { loading: true, failed: false, reply: current[id]?.reply ?? null },
    }));
    try {
      const response = await fetch('/api/admin/inquiries/' + id + '/reply', { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!replyStatusMounted.current || replyStatusSequences.current[id] !== sequence) return;
      const reply = data?.reply;
      if (!response.ok || (reply !== null && (
        typeof reply !== 'object'
        || typeof reply.operationId !== 'string'
        || typeof reply.body !== 'string'
        || !(reply.sentAt === null || typeof reply.sentAt === 'string')
        || typeof reply.retryable !== 'boolean'
      ))) {
        setReplyStates((current) => ({ ...current, [id]: { loading: false, failed: true, reply: current[id]?.reply ?? null } }));
        return;
      }
      const state: ReplyStatus['reply'] = reply ? {
        operationId: reply.operationId,
        body: reply.body,
        sentAt: reply.sentAt,
        retryable: reply.retryable,
        recoveryAvailable: reply.recoveryAvailable === true,
        abandonable: reply.abandonable === true,
      } : null;
      if (state && !state.sentAt) {
        replyOperationIds.current[id] = state.operationId;
        setReplyDraftLocked((current) => ({ ...current, [id]: true }));
        setReplyBodies((current) => ({ ...current, [id]: state.body }));
      } else if (state?.sentAt) {
        delete replyOperationIds.current[id];
        setReplyDraftLocked((current) => ({ ...current, [id]: false }));
      } else {
        // A rejected request can fail before its reservation reaches the database.
        // Once a fresh status read confirms that no operation exists, let the admin
        // edit the draft and discard the operation ID that was never persisted.
        delete replyOperationIds.current[id];
        setReplyDraftLocked((current) => ({ ...current, [id]: false }));
      }
      setReplyStates((current) => ({ ...current, [id]: { loading: false, failed: false, reply: state } }));
    } catch {
      if (replyStatusMounted.current && replyStatusSequences.current[id] === sequence) {
        setReplyStates((current) => ({ ...current, [id]: { loading: false, failed: true, reply: current[id]?.reply ?? null } }));
      }
    }
  };

  // 受付番号のリンクで開いた1件も、一覧で手で開いたときと同じく返信履歴を読む
  // （読まないと返信欄が無効のままになる・Codex 指摘 SLACK-12）。開くのは最初の1回だけ。
  const focusReplyRequested = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || focusReplyRequested.current === focusId) return;
    focusReplyRequested.current = focusId;
    void Promise.resolve().then(() => loadReplyStatus(focusId));
  });

  /**
   * 【2026年7月28日 新設】問い合わせへの返信を CareLink から直接送る。
   * 以前は mailto: リンクで担当者のメールアプリを開いており、返信が担当者個人の
   * アドレスから送られていた（/legal に support@carelink-jp.com を載せているのに
   * 別アドレスから返事が届く状態）。API 経由なら差出人が必ず運営アドレスに固定される。
   */
  const sendReply = async (id: string) => {
    const body = (replyBodies[id] ?? '').trim();
    if (!body || replyingId) return;
    const operationId = replyOperationIds.current[id] ?? crypto.randomUUID();
    replyOperationIds.current[id] = operationId;
    setReplyDraftLocked((current) => ({ ...current, [id]: true }));
    setReplyingId(id);
    try {
      const res = await fetch(`/api/admin/inquiries/${id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, operationId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // 送信失敗時は本文を消さない（書き直しをさせない）。
        if (pageMounted.current) {
          if (typeof data?.providerMessageId === 'string' && UUID_REGEX.test(data.providerMessageId)) {
            setProviderMessageIds((current) => ({ ...current, [id]: data.providerMessageId }));
          }
          setToast({ type: 'error', message: data?.error || '返信の送信に失敗しました' });
          await loadReplyStatus(id);
        }
        return;
      }
      if (!pageMounted.current) return;
      if (data?.ok !== true) {
        setToast({ type: 'error', message: '送信結果を確認できません。重複防止のため送信状態を再読み込みしてください' });
        await loadReplyStatus(id);
        return;
      }
      setToast({
        type: data.warning ? 'error' : 'success',
        message: data.warning
          ? 'メールは送信済みですが、チケット状態を更新できませんでした。送信は再実行されません'
          : '返信を送信しました',
      });
      setReplyBodies((prev) => ({ ...prev, [id]: '' }));
      delete replyOperationIds.current[id];
      setReplyDraftLocked((current) => ({ ...current, [id]: false }));
      await loadReplyStatus(id);
      await load();
    } catch {
      // Keep the draft if the result is unknown. Do not make an automatic retry
      // because the provider may have accepted the message before the timeout.
      if (pageMounted.current) {
        setToast({ type: 'error', message: '送信結果を確認できません。重複送信を避けるため再送せず、送信状況を確認してください' });
        await loadReplyStatus(id);
      }
    } finally {
      if (pageMounted.current) setReplyingId(null);
    }
  };

  const reconcileReply = async (id: string) => {
    const reply = replyStates[id]?.reply;
    const providerMessageId = (providerMessageIds[id] ?? '').trim();
    if (!reply || reply.sentAt || !reply.recoveryAvailable || replyingId || !UUID_REGEX.test(providerMessageId)) return;
    setReplyingId(id);
    try {
      const response = await fetch(`/api/admin/inquiries/${id}/reply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reconcile', operationId: reply.operationId, providerMessageId }),
      });
      const data = await response.json().catch(() => null);
      if (!pageMounted.current) return;
      setToast({ type: response.ok && data?.ok === true && !data.warning ? 'success' : 'error',
        message: response.ok && data?.ok === true
          ? '送信サービスの受理記録を照合しました。メールの再送はしていません。受信箱への到着は別確認です'
          : '受理記録を確定できません。未確定のまま保持し、メールは再送していません' });
      await loadReplyStatus(id);
      await load();
    } catch {
      if (pageMounted.current) setToast({ type: 'error', message: '照合結果を確認できません。再送せず送信状態を再読み込みしてください' });
    } finally {
      if (pageMounted.current) setReplyingId(null);
    }
  };

  // 24時間を過ぎても送信結果が確定しない返信を「未送信」として閉じる。
  // メールは送らない。閉じた後の返信は新しい操作IDで別の返信として送る。
  const abandonReply = async (id: string) => {
    const reply = replyStates[id]?.reply;
    if (!reply || reply.sentAt || !reply.abandonable || !abandonConfirmed[id] || replyingId) return;
    setReplyingId(id);
    try {
      const response = await fetch(`/api/admin/inquiries/${id}/reply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'abandon', operationId: reply.operationId, confirmNotDelivered: true }),
      });
      const data = await response.json().catch(() => null);
      if (!pageMounted.current) return;
      setToast({ type: response.ok && data?.ok === true ? 'success' : 'error',
        message: response.ok && data?.ok === true
          ? '未送信として確定しました。メールは送っていません。必要なら新しい返信として送信してください'
          : data?.error || '未送信として確定できませんでした。送信状況を再読み込みしてください' });
      setAbandonConfirmed((current) => ({ ...current, [id]: false }));
      await loadReplyStatus(id);
    } catch {
      if (pageMounted.current) setToast({ type: 'error', message: '確定結果を確認できません。送信状況を再読み込みしてください' });
    } finally {
      if (pageMounted.current) setReplyingId(null);
    }
  };

  // 「解決済みにする」ボタンの動作確認用。押しても問い合わせは変わらないテスト用のボタンを Slack に送る
  const sendSlackTest = async () => {
    if (sendingSlackTest) return;
    setSendingSlackTest(true);
    try {
      const res = await fetch('/api/admin/inquiries/slack-test', { method: 'POST', cache: 'no-store' });
      if (!pageMounted.current) return;
      setToast(res.ok
        ? { type: 'success', message: 'Slack にテスト通知を送りました。ボタンを押して動作を確認してください' }
        : { type: 'error', message: res.status === 429 ? 'テスト通知は10分に3回までです。少し待ってから送ってください' : 'テスト通知を送れませんでした' });
    } catch {
      if (pageMounted.current) setToast({ type: 'error', message: 'テスト通知を送れませんでした。通信状況を確認してください' });
    } finally {
      if (pageMounted.current) setSendingSlackTest(false);
    }
  };

  const openCount = contacts.filter(c => c.ticket_status === 'open').length;

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-5">
      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">問い合わせ管理</h1>
          {openCount > 0 && statusFilter === 'open' && (
            <p className="text-sm text-sky-600 mt-0.5">このページに{openCount}件の新着問い合わせ</p>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={sendSlackTest} disabled={sendingSlackTest} className="text-sm px-3 py-1.5 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 disabled:opacity-50">Slackにテスト通知</button>
          <button type="button" onClick={load} className="text-sm px-3 py-1.5 bg-sky-100 text-sky-700 rounded-lg hover:bg-sky-200">更新</button>
        </div>
      </div>

      <NotificationReconciliation />

      {/* ステータスフィルター */}
      <div className="flex flex-wrap gap-2">
        {(['open', 'in_progress', 'waiting', 'resolved', 'closed', ''] as const).map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => {
              statusFilterRef.current = s;
              setStatusFilter(s);
            }}
            className={`text-xs px-3 py-1.5 rounded-full font-medium transition-colors ${
              statusFilter === s
                ? 'bg-sky-500 text-white'
                : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'
            }`}
          >
            {s === '' ? 'すべて' : TICKET_STATUS_CONFIG[s as keyof typeof TICKET_STATUS_CONFIG]?.label ?? s}
          </button>
        ))}
      </div>

      {focusId && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm">
          <span>受付番号 <span className="font-mono break-all">{focusId}</span> の問い合わせだけを表示しています。</span>
          <button type="button" onClick={clearFocus} className="text-sky-700 underline">すべての問い合わせを表示</button>
        </div>
      )}

      {/* チケット一覧 */}
      {loading ? (
        <div className="py-12 text-center">
          <div className="w-6 h-6 border-2 border-sky-500 border-t-transparent rounded-full animate-spin mx-auto" />
        </div>
      ) : loadError === 'forbidden' ? (
        <div role="alert" className="bg-white rounded-xl border border-rose-200 p-8 text-center">
          <p className="font-bold">このアカウントでは運営宛の問い合わせを閲覧できません。</p>
          <p className="mt-2 text-sm">右上のアカウントメニューからログアウトし、運営管理者のアカウントでログインしてください。</p>
        </div>
      ) : loadError === 'unauthorized' ? (
        <div role="alert" className="bg-white rounded-xl border border-rose-200 p-8 text-center">
          <p className="font-bold">ログインが必要です。</p>
          <Link href={`/auth/login?redirect=${encodeURIComponent(focusId ? `/admin/inquiries?id=${focusId}` : '/admin/inquiries')}`} className="mt-4 inline-block underline">ログイン画面へ</Link>
        </div>
      ) : loadError ? (
        <LoadError onRetry={load} message="問い合わせの読み込みに失敗しました" />
      ) : contacts.length === 0 ? (
        <div className="py-12 text-center text-gray-500 text-sm">
          {statusFilter === 'open' ? '新着の問い合わせはありません' : '問い合わせがありません'}
        </div>
      ) : (
        <div className="space-y-3">
          {contacts.map((c) => (
            <div key={c.id} className="bg-white rounded-xl border border-gray-100 overflow-hidden">
              {/* ヘッダー行 */}
              <div
                className="flex items-start gap-3 p-4 cursor-pointer hover:bg-gray-50 transition-colors"
                onClick={() => {
                  if (expandedId === c.id) {
                    setExpandedId(null);
                  } else {
                    setExpandedId(c.id);
                    void loadReplyStatus(c.id);
                  }
                }}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${TICKET_STATUS_CONFIG[c.ticket_status].className}`}>
                      {TICKET_STATUS_CONFIG[c.ticket_status].label}
                    </span>
                    <span className={`text-xs ${PRIORITY_CONFIG[c.priority].className}`}>
                      [{PRIORITY_CONFIG[c.priority].label}]
                    </span>
                    {c.inquiry_type && (
                      <span className="text-xs text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded-sm">{c.inquiry_type}</span>
                    )}
                    <span className="text-xs text-gray-500">
                    {c.created_at
                      ? new Date(c.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                      : '日時未設定'}
                    </span>
                  </div>
                  <p className="text-sm font-bold text-gray-800 truncate">{c.name}</p>
                  <p className="text-xs text-gray-500">{c.email}{c.phone ? ` / ${c.phone}` : ''}</p>
                </div>
                <svg
                  className={`w-4 h-4 text-gray-500 shrink-0 mt-1 transition-transform ${expandedId === c.id ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </div>

              {/* 展開エリア */}
              {expandedId === c.id && (
                <div className="border-t border-gray-100 p-4 space-y-4">
                  <p className="text-sm text-gray-700 whitespace-pre-wrap bg-gray-50 rounded-lg p-3">
                    {c.message}
                  </p>
                  <p className="text-xs text-gray-500">受付番号：<span className="font-mono break-all">{c.id}</span></p>

                  {/* 流入元情報 */}
<div className="bg-sky-50 border border-sky-100 rounded-lg p-3">
  <p className="text-xs font-bold text-sky-700 mb-2">流入元情報</p>

  {c.traffic_source ? (
    <div className="text-xs text-gray-600 space-y-1">
      <p>
        <span className="font-medium">流入元：</span>
        {c.traffic_source.source}
      </p>

      <p>
        <span className="font-medium">メディア：</span>
        {c.traffic_source.medium ?? '不明'}
      </p>

      <p>
        <span className="font-medium">入口ページ：</span>
        {c.traffic_source.landingPath}
      </p>

      {c.traffic_source.referrerHost && (
        <p>
          <span className="font-medium">参照元：</span>
          {c.traffic_source.referrerHost}
        </p>
      )}
    </div>
  ) : (
    <p className="text-xs text-gray-500">流入元：不明</p>
  )}
</div>

{/* 対応状況・優先度 */}
                  {/* 2026年11月26日: 見出しの無い select では「何を変える欄か」「解決済みにするにはどうするか」が
                      分からなかったため、対応状況をボタンの列にして今の状態を色で示し、見出しを付けた。 */}
                  <div className="rounded-xl border border-gray-200 bg-white p-3 space-y-3">
                    <div>
                      <p id={`status-label-${c.id}`} className="text-xs font-bold text-gray-600 mb-2">対応状況</p>
                      <div role="group" aria-labelledby={`status-label-${c.id}`} className="flex flex-wrap gap-2">
                        {Object.entries(TICKET_STATUS_CONFIG).map(([val, { label }]) => {
                          const current = c.ticket_status === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              aria-pressed={current}
                              disabled={savingId !== null || current}
                              onClick={() => updateTicket(c.id, { ticket_status: val as Contact['ticket_status'] })}
                              className={`min-h-[40px] rounded-full px-4 text-sm font-medium border transition-colors disabled:cursor-not-allowed ${
                                current
                                  // 今の状態は塗りつぶしで示す。状態ごとの淡い色（bg-sky-100 等）は店舗向けの配色テーマに
                                  // 上書きされて他のボタンと見分けがつかなかったため、テーマの主色（--primary）に白文字にした
                                  // （白文字とのコントラストは globals.css の --primary の値で、店舗テーマ・ブランド色とも AA を満たす）
                                  ? 'bg-[var(--primary)] text-white font-bold border-transparent shadow-sm'
                                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50'
                              }`}
                            >
                              {current ? `✓ ${label}` : label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="mt-2 text-xs text-gray-500">やり取りが終わったら「解決済み」を押してください。毎朝の Slack 通知に出なくなります。</p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-gray-600">
                      優先度
                      <select
                        value={c.priority}
                        disabled={savingId !== null}
                        onChange={(e) => updateTicket(c.id, { priority: e.target.value as Contact['priority'] })}
                        className="text-sm font-normal border border-gray-300 rounded-lg px-2 py-1.5 bg-white disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {Object.entries(PRIORITY_CONFIG).map(([val, { label }]) => (
                          <option key={val} value={val}>{label}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* 内部メモ */}
                  <div>
                    <label className="text-xs font-bold text-gray-600 mb-1 block">内部メモ</label>
                    <textarea
                      value={editingNotes[c.id] ?? (c.ticket_notes || '')}
                      onChange={(e) => setEditingNotes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      rows={2}
                      placeholder="対応履歴・メモを記入..."
                      maxLength={2000}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-none focus:outline-hidden focus:ring-2 focus:ring-sky-400"
                    />
                    <button
                      type="button"
                      disabled={savingId !== null}
                      onClick={() => updateTicket(c.id, { ticket_notes: editingNotes[c.id] ?? c.ticket_notes ?? '' })}
                      className="mt-1 text-xs px-3 py-1.5 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      メモを保存
                    </button>
                  </div>

                  {/* 返信フォーム（CareLink から直接送信・差出人は運営アドレスに固定） */}
                  {c.email ? (
                    <div className="border-t border-gray-100 pt-4">
                      {replyStates[c.id]?.loading && (
                        <p role="status" className="mb-3 text-xs text-gray-500">返信履歴を確認しています...</p>
                      )}
                      {replyStates[c.id]?.failed && (
                        <div role="alert" className="mb-3 flex items-center gap-2 text-xs text-red-700">
                          <span>送信状況を確認できません。確認できるまで返信送信を停止しています。</span>
                          <button type="button" onClick={() => void loadReplyStatus(c.id)} className="underline">再読み込み</button>
                        </div>
                      )}
                      {replyStates[c.id]?.reply?.sentAt && (
                        <div className="mb-3 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900">
                          <p className="font-semibold">前回の返信（送信記録あり）</p>
                          <p className="mt-1 whitespace-pre-wrap">{replyStates[c.id].reply?.body}</p>
                        </div>
                      )}
                      {replyStates[c.id]?.reply && !replyStates[c.id].reply?.sentAt && (
                        <div role="status" className="mb-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                          <p className="font-semibold">送信結果が未確定の返信があります</p>
                          <p className="mt-1 whitespace-pre-wrap">{replyStates[c.id].reply?.body}</p>
                          <p className="mt-1">
                            {replyStates[c.id].reply?.retryable
                              ? '本文と同じ操作IDを維持して再試行できます。'
                              : '冪等保持期間を過ぎたため自動再送できません。送信記録の確認が必要です。'}
                          </p>
                          {replyStates[c.id].reply?.recoveryAvailable && (
                            <div className="mt-3 space-y-2">
                              <label htmlFor={'provider-message-' + c.id} className="block">送信サービスのメールID（管理者が受理記録から取得）</label>
                              <input id={'provider-message-' + c.id} value={providerMessageIds[c.id] ?? ''}
                                onChange={(event) => setProviderMessageIds((current) => ({ ...current, [c.id]: event.target.value }))}
                                maxLength={36} className="w-full rounded-sm border p-2" />
                              <button type="button" onClick={() => void reconcileReply(c.id)}
                                disabled={replyingId !== null || replyStates[c.id].loading || replyStates[c.id].failed || !UUID_REGEX.test((providerMessageIds[c.id] ?? '').trim())}
                                className="underline disabled:opacity-50">受理記録を照合（メールは再送しません）</button>
                              <p>操作ID・宛先・差出人・件名・本文が一致した記録のみ確定します。IDだけでは確定しません。</p>
                            </div>
                          )}
                          {replyStates[c.id].reply?.abandonable && (
                            <div className="mt-3 space-y-2 border-t border-amber-200 pt-3">
                              <p>送信サービスのログでタグ <code>carelink_reply_operation</code> = <code>{replyStates[c.id].reply?.operationId}</code> のメールが存在しないことを確認できた場合だけ、未送信として確定できます。確定してもメールは送りません。</p>
                              <label className="flex items-start gap-2">
                                <input type="checkbox" checked={Boolean(abandonConfirmed[c.id])}
                                  onChange={(event) => setAbandonConfirmed((current) => ({ ...current, [c.id]: event.target.checked }))} />
                                <span>送信サービスのログに該当メールが無いことを確認しました</span>
                              </label>
                              <button type="button" onClick={() => void abandonReply(c.id)}
                                disabled={replyingId !== null || replyStates[c.id].loading || replyStates[c.id].failed || !abandonConfirmed[c.id]}
                                className="underline disabled:opacity-50">未送信として確定（メールは送りません）</button>
                            </div>
                          )}
                        </div>
                      )}
                      <Link href={'/admin/mail?contactId=' + c.id} className="mb-3 inline-block text-sm text-sky-700 underline">メール画面で開く</Link>
                      <label htmlFor={'reply-' + c.id} className="block text-xs font-bold text-gray-600 mb-1.5">
                        {c.name} 様に返信
                      </label>
                      <textarea
                        id={'reply-' + c.id}
                        value={replyBodies[c.id] ?? ''}
                        disabled={
                          !replyStates[c.id]
                          || replyStates[c.id].loading
                          || replyStates[c.id].failed
                          || Boolean(replyStates[c.id].reply && !replyStates[c.id].reply?.sentAt && !replyStates[c.id].reply?.retryable)
                          || Boolean(replyDraftLocked[c.id])
                        }
                        onChange={(e) => setReplyBodies((prev) => ({ ...prev, [c.id]: e.target.value }))}
                        rows={5}
                        maxLength={5000}
                        className="form-input w-full text-sm"
                      />
                      <div className="flex items-center justify-between gap-3 mt-2 flex-wrap">
                        <p className="text-xs text-gray-500">
                          差出人は CareLink 運営アドレスになります（{c.email} 宛）
                        </p>
                        <button
                          type="button"
                          onClick={() => sendReply(c.id)}
                          disabled={
                            !(replyBodies[c.id] ?? '').trim()
                            || replyingId === c.id
                            || !replyStates[c.id]
                            || replyStates[c.id].loading
                            || replyStates[c.id].failed
                            || Boolean(replyStates[c.id].reply && !replyStates[c.id].reply?.sentAt && !replyStates[c.id].reply?.retryable)
                          }
                          className="btn-primary gap-1.5 text-sm px-4! py-2! disabled:opacity-50"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                          </svg>
                          {replyingId === c.id ? '送信中...' : '返信を送信'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="border-t border-gray-100 pt-4 text-xs text-gray-500">
                      メールアドレスの登録が無いため、この問い合わせにはメール返信できません。
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!loading && !loadError && nextCursor && (
        <div className="text-center">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="text-sm px-4 py-2 border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {loadingMore ? '読み込み中...' : 'さらに読み込む'}
          </button>
        </div>
      )}
    </div>
  );
}
