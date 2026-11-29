'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createBrowserSupabaseClient } from '@/lib/supabase-browser';
import { loginSchema, type LoginFormData } from '@/lib/validations-auth';
import Toast from '@/components/Toast';
import { isLineLoginEnabled } from '@/lib/line-availability';
import { loginDestination, readStoreAccess, type StoreAccess } from '@/lib/post-login-landing';
import { isPlatformSupportPath } from '@/lib/platform-support-path';
import { SALON_RECOVERY_PATH } from '@/lib/salon-browser-context';
import { verifyAuthUser } from '@/lib/auth-verification';
import { SITE_URL } from '@/lib/constants';
import { useClientReady } from '@/lib/use-client-ready';
import { isStoreManagementRedirect } from '@/lib/store-login';
import { clearAccountLocalData, LOCAL_DATA_CLEAR_FAILED } from '@/lib/client-storage';
import { markClientCleanupNeeded, completeClientCleanupMarker } from '@/lib/client-cleanup-marker';
import { releaseThisDevicePush } from '@/hooks/usePushSubscription';
import Button from '@/components/ui/Button';

export default function LoginPage() {
  // 見出し・カード外枠は Suspense の外（=SSR）で描画する。
  // useSearchParams を使う LoginContent を Suspense で包むと、フォールバックが
  // SSR HTML になるため、見出しを内側に置くと h1 が SSR されず（a11y/SEO 劣化・
  // E2E のヘッダ可視チェック失敗）になる。見出しを外出しして常に SSR で出す。
  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-lg p-8">
          <h1 className="text-2xl font-bold text-center mb-8">ログイン</h1>
          <Suspense fallback={<div className="min-h-[420px]" />}>
            <LoginContent />
          </Suspense>
        </div>
      </div>
    </div>
  );
}

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientReady = useClientReady();
  // 🔴 旧ガード（先頭2文字だけを見る判定）は `/\evil.com` を通してしまい、Next 16.3.0 の
  // App Router は解決後の origin で外部遷移してしまう（safe-redirect.ts のコメント参照）。
  // safeRedirect で「解決後の origin が同一か」に統一する。
  // このコンポーネントは 'use client' でも SSR される（useSearchParams は SSR 時にも値を持つ）ため
  // window は使えない。SSR 時は SITE_URL（本番オリジン）を仮の origin として使うが、
  // redirect に渡ってくる値は常に相対パスなので、相対パス解決の origin は渡した origin と
  // トリビアルに一致し判定結果は変わらない（絶対 URL が来た場合のみ影響し得るが、
  // 本アプリがこのページへ渡す redirect は常に相対パス）。クライアント側では
  // window.location.origin を使い、プレビュー環境等でも同一オリジン判定が正しく働く。
  const origin = typeof window !== 'undefined' ? window.location.origin : SITE_URL;
  // 戻り先の指定が無いときは /auth/landing（店舗を管理できるアカウントは /admin・それ以外は /mypage）。
  const redirect = loginDestination(searchParams.get('redirect'), origin);
  const storeManagementLogin = isStoreManagementRedirect(redirect);
  const errorParam = searchParams.get('error');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(
    errorParam === 'line_not_linked'
      ? { type: 'error', message: 'このLINEアカウントは、まだCareLinkのアカウントにつながっていません。メールアドレスまたはGoogleでログインしてから、マイページの「LINE連携」でつないでください。はじめての方は新規登録をお願いします。' }
      : errorParam === 'line_link_required'
      ? { type: 'error', message: 'LINE の連携を再確認してください。以前からお使いのアカウントでログインして、LINE を連携してください。' }
      : errorParam === 'line_auth_unavailable'
        ? { type: 'error', message: 'LINE ログインの確認結果が不明です。時間をおいて同じ LINE アカウントで再確認してください。' }
      : errorParam?.startsWith('line_')
      ? { type: 'error', message: 'LINEログインに失敗しました。もう一度お試しください。' }
      : errorParam === 'callback_failed'
        // 確認メールのリンクを別のブラウザ・メールアプリで開くと、ログインの引き継ぎ（PKCE）だけが失敗し、
        // メールアドレスの確認そのものは済んでいることが多い。「時間をおいて」では誰も先へ進めないため、
        // このままログインするよう案内する（戻り先は redirect に残してある）。
        ? { type: 'error', message: 'このブラウザではログインを完了できませんでした。メールアドレスの確認は完了している可能性があります。登録したメールアドレスとパスワードで、このままログインしてください。' }
      : null
  );

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  });
  const [showPassword, setShowPassword] = useState(false);
  const [currentAccount, setCurrentAccount] = useState<{ email: string | undefined; storeAccess: StoreAccess } | null>(null);
  const [sessionCheck, setSessionCheck] = useState<{ destination: string; state: 'verified' | 'unauthenticated' | 'unavailable' } | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [switchSignedOut, setSwitchSignedOut] = useState(false);
  const authInFlight = useRef(false);
  const navigationStarted = useRef(false);
  const sessionObservationVersion = useRef(0);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null);
  const [resendStatus, setResendStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [resendCoolingDown, setResendCoolingDown] = useState(false);
  const authBusy = isSubmitting || isGoogleSigningIn || resendStatus === 'sending';

  useEffect(() => {
    if (!resendCoolingDown) return;
    const timer = window.setTimeout(() => setResendCoolingDown(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [resendCoolingDown]);

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        authInFlight.current = false;
        navigationStarted.current = false;
        setIsGoogleSigningIn(false);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  // ログイン済みユーザーが /auth/login に来た場合(ブックマーク・戻る操作・リンク共有等)、
  // フォームを表示し続けるとヘッダーだけログイン済みに見えて「ログインできない」と誤解される
  // 店舗管理へのログインはアカウント選択を表示する。通常の利用者ログインは目的地へ進める。
  useEffect(() => {
    let active = true;
    const version = sessionObservationVersion.current;
    const checkSession = async () => {
      try {
        const identity = await verifyAuthUser(createBrowserSupabaseClient().auth);
        if (!active || version !== sessionObservationVersion.current) return;
        if (storeManagementLogin) {
          setSessionCheck({ destination: redirect, state: identity.state });
          if (identity.state === 'unauthenticated') setCurrentAccount(null);
        }
        if (active && identity.state === 'verified') {
          if (storeManagementLogin) {
            // 店舗を持たないアカウントに「このアカウントで管理画面を開く」を見せると、押しても
            // 権限エラーへ戻されるだけになる。先に owner/admin の所属を確かめる（取得できない場合は
            // 否定と断定せずリンクを残す。/admin 側の middleware が改めて確認する）。
            const storeAccess = isPlatformSupportPath(redirect.split(/[?#]/)[0])
              ? 'unknown' as const
              : await readStoreAccess(createBrowserSupabaseClient(), identity.user.id);
            if (!active || version !== sessionObservationVersion.current) return;
            setCurrentAccount({ email: identity.user.email, storeAccess });
          }
          else if (!navigationStarted.current) { navigationStarted.current = true; router.replace(redirect); }
        }
      } catch {
        if (active && version === sessionObservationVersion.current) {
          navigationStarted.current = false;
          if (storeManagementLogin) setSessionCheck({ destination: redirect, state: 'unavailable' });
        }
      }
    };
    void checkSession();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redirect, storeManagementLogin, checkAttempt]);

  const switchAccount = async () => {
    if (authInFlight.current) return;
    authInFlight.current = true;
    setSwitchingAccount(true);
    setToast(null);
    try {
      markClientCleanupNeeded();
      if (!switchSignedOut) {
        await clearAccountLocalData();
        // 前のアカウント宛ての通知がこの端末に出続けないよう、signOut の前に端末の通知を外す。
        await releaseThisDevicePush({ serverRow: true });
        const result = await createBrowserSupabaseClient().auth.signOut({ scope: 'local' });
        if (result.error !== null) throw new Error('account logout not confirmed');
        setSwitchSignedOut(true);
      }
      await clearAccountLocalData();
      completeClientCleanupMarker();
      setSessionCheck({ destination: redirect, state: 'unauthenticated' });
      setCurrentAccount(null);
      setSwitchSignedOut(false);
      // Auth subscribers update the header. Refreshing this already-public
      // login document can race the user's next login/navigation; protected
      // destinations reverify the new identity on their own request.
    } catch {
      setToast({ type: 'error', message: `アカウントの切り替え準備を完了できませんでした。再試行してください。${LOCAL_DATA_CLEAR_FAILED}` });
    } finally {
      authInFlight.current = false;
      setSwitchingAccount(false);
    }
  };

  const onSubmit = async (data: LoginFormData) => {
    if (authInFlight.current || navigationStarted.current) return;
    authInFlight.current = true;
    // A delayed pre-submit observation must not start a competing navigation.
    sessionObservationVersion.current += 1;
    setVerificationEmail(null);
    setResendStatus('idle');
    setToast(null);
    try {
      const supabase = createBrowserSupabaseClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });

      if (error) {
        if (error.code === 'email_not_confirmed') {
          setVerificationEmail(data.email);
          // Signup already sends the first confirmation email. Moving here
          // must not expose an immediately usable resend button.
          setResendCoolingDown(true);
          return;
        }
        const message = error.code === 'invalid_credentials'
          ? 'メールアドレスまたはパスワードが正しくありません'
          : error.status === 429 || error.code === 'over_request_rate_limit' || error.code === 'over_email_send_rate_limit'
            ? 'ログインの試行回数が上限に達しました。時間をおいてもう一度お試しください。'
            : 'ログイン認証に接続できませんでした。時間をおいてもう一度お試しください。';
        setToast({ type: 'error', message });
        return;
      }

      navigationStarted.current = true;
      router.push(redirect);
      // The destination verifies the new identity. Refreshing this outgoing
      // document would race this navigation and the user's next destination.
    } catch {
      navigationStarted.current = false;
      setToast({ type: 'error', message: 'ログイン認証に接続できませんでした。時間をおいてもう一度お試しください。' });
    } finally {
      authInFlight.current = false;
    }
  };

  const resendConfirmation = async () => {
    if (!verificationEmail || resendCoolingDown || authInFlight.current) return;
    authInFlight.current = true;
    setResendStatus('sending');
    try {
      const { error } = await createBrowserSupabaseClient().auth.resend({
        type: 'signup', email: verificationEmail,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?redirect=${encodeURIComponent(redirect)}` },
      });
      setResendStatus(error ? 'error' : 'sent');
    } catch {
      setResendStatus('error');
    } finally {
      // 結果不明のタイムアウトでも連打・即再送を防ぐ。到達を確認したとは表示しない。
      setResendCoolingDown(true);
      authInFlight.current = false;
    }
  };

  const startGoogleLogin = async () => {
    if (authInFlight.current) return;
    authInFlight.current = true;
    setIsGoogleSigningIn(true);
    try {
      const supabase = createBrowserSupabaseClient();
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: `${window.location.origin}/auth/callback?redirect=${encodeURIComponent(redirect)}`,
          ...(storeManagementLogin ? { queryParams: { prompt: 'select_account' } } : {}) },
      });
      if (error || !data.url) throw new Error('oauth_start_failed');
    } catch {
      authInFlight.current = false;
      setIsGoogleSigningIn(false);
      setToast({ type: 'error', message: 'Googleでのログインを開始できませんでした。時間をおいてもう一度お試しください。' });
    }
  };

  // 【2026年7月28日】ヘッダーの「店舗ログイン」から来た場合（redirect=/admin）は、
  // 客用ログインと同じ画面に見えて「ここで合っているのか」が分からなかった。
  // h1 は SSR 維持のため触らず（上のコメント参照）、この補足行で着地点を明示する。
  const isStoreLogin = redirect.startsWith('/admin');

  if (storeManagementLogin && (!sessionCheck || sessionCheck.destination !== redirect)) {
    return <p role="status">ログイン中のアカウントを確認しています…</p>;
  }
  if (storeManagementLogin && sessionCheck?.state === 'unavailable') {
    return <div className="space-y-4">
      <p role="alert">ログイン状態を確認できません。アカウントの切り替え前に、再確認してください。</p>
      <Button variant="secondary" size="lg" fullWidth onClick={() => { setSessionCheck(null); setCheckAttempt(value => value + 1); }}>ログイン状態を再確認</Button>
    </div>;
  }
  if (currentAccount && storeManagementLogin) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-bold">店舗ログイン</h2>
        <p className="text-sm break-all">
          {switchSignedOut ? 'ログアウト済みです。端末の下書き削除を再試行してください。' : `ログイン中：${currentAccount.email ?? 'メールアドレス未設定'}`}
        </p>
        {errorParam === 'store_access_required' && <div className="space-y-2 text-sm text-gray-700">
          <p role="alert">このアカウントでは、お店を管理できません。</p>
          <p>お店を登録したアカウントでログインしてください。</p>
        </div>}
        {errorParam !== 'store_access_required' && currentAccount.storeAccess === 'none' && !switchSignedOut && <div className="space-y-2 text-sm text-gray-700">
          <p role="alert">このアカウントには、管理できるお店がありません。</p>
          <p>お店を登録したアカウントでログインするか、掲載を申し込んでください。</p>
        </div>}
        {!switchSignedOut && errorParam !== 'store_access_required' && currentAccount.storeAccess !== 'none' && <Button href={redirect} prefetch="auto" size="lg" fullWidth>このアカウントで管理画面を開く</Button>}
        <div className="rounded-lg bg-gray-50 p-3 text-xs leading-relaxed text-gray-600">
          <p className="font-medium text-gray-700">登録したお店・写真・予約はそのままです。</p>
          <p className="mt-1">このブラウザーにある入力途中の内容・写真は、切り替えると消えます。</p>
        </div>
        <Button variant={errorParam === 'store_access_required' ? 'primary' : 'secondary'} size="lg" fullWidth disabled={switchingAccount} onClick={switchAccount}>
          {switchingAccount ? '切り替え準備中…' : switchSignedOut ? '端末の下書き削除を再試行' : '別のアカウントでログイン'}
        </Button>
        {/* 申込（/register）を経ずに /admin/onboarding で作ると、掲載申込の内容が取り込まれない。
            申込済みの人は /register/recover で申込を選んで引き継ぐ。 */}
        {!switchSignedOut && <div className="border-t border-gray-100 pt-4 text-center text-sm space-y-2">
          <p><Link href="/register" className="text-sky-700 underline">新しくお店を登録する</Link></p>
          <p className="text-xs text-gray-600">掲載を申し込み済みの方は<Link href={SALON_RECOVERY_PATH} className="text-sky-700 underline">申込の続きから</Link>進めてください。</p>
        </div>}
        {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
      </div>
    );
  }

  return (
    <>
          {isStoreLogin && (
            <p className="-mt-4 mb-6 text-center text-sm text-sky-700 bg-sky-50 rounded-lg px-4 py-2.5">
              施設オーナーさま向けのログインです。
              <br />
              ログイン後、管理画面へ移動します。
            </p>
          )}
          <form onSubmit={(event) => { void handleSubmit(onSubmit)(event); }} noValidate className="space-y-4">
            <fieldset disabled={!clientReady} className="space-y-4">
            <div>
              <label htmlFor="login-email" className="form-label">メールアドレス</label>
              <input
                {...register('email')}
                id="login-email"
                type="email"
                className="form-input"
                autoComplete="email"
                aria-required="true"
              />
              {errors.email && <p className="form-error" role="alert">{errors.email.message}</p>}
            </div>

            <div>
              <label htmlFor="login-password" className="form-label">パスワード</label>
              <div className="relative">
                <input
                  {...register('password')}
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input pr-10"
                  autoComplete="current-password"
                  aria-required="true"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'パスワードを隠す' : 'パスワードを表示'}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-[32px] min-h-[32px] rounded text-gray-500 hover:text-gray-600"
                >
                  {showPassword ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17.94 17.94A10.94 10.94 0 0112 20c-6 0-10-6-10-8a11.28 11.28 0 013.16-4.5" />
                      <path d="M9.9 4.24A9.6 9.6 0 0112 4c6 0 10 6 10 8a11.24 11.24 0 01-1.87 2.87" />
                      <path d="M14.12 14.12a3 3 0 11-4.24-4.24" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2 12s4-8 10-8 10 8 10 8-4 8-10 8-10-8-10-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
              {errors.password && <p className="form-error" role="alert">{errors.password.message}</p>}
            </div>

            <Button type="submit" disabled={authBusy} size="lg" fullWidth>
              {isSubmitting ? 'ログイン中...' : 'ログイン'}
            </Button>
            </fieldset>
          </form>

          {verificationEmail && (
            <section className="mt-4 rounded-lg bg-sky-50 p-4 text-sm text-sky-900" aria-label="メールアドレスの確認">
              <p role="status">メールアドレスの確認が必要です。受信箱と迷惑メールフォルダをご確認ください。</p>
              <p className="mt-2">届いていない場合は確認メールの再送をお試しください。届いた最新のメールを同じブラウザで開いてください。</p>
              <button type="button" onClick={resendConfirmation} disabled={authBusy || resendCoolingDown} className="mt-3 underline disabled:opacity-50">
                {resendStatus === 'sending' ? '再送受付中...' : resendCoolingDown ? '再送は60秒ほどお待ちください' : '確認メールを再送'}
              </button>
              {resendStatus === 'sent' && <p role="status" className="mt-2">再送を受け付けました。確認が必要なアカウントにはメールが届きます。</p>}
              {resendStatus === 'error' && <p role="alert" className="mt-2">再送を完了できませんでした。時間をおいてもう一度お試しください。</p>}
            </section>
          )}

          <div className="my-6">
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-gray-200" />
              </div>
              <div className="relative flex justify-center text-sm">
                <span className="bg-white px-4 text-gray-500">または</span>
              </div>
            </div>
          </div>

          {/* LINE ログインは LINE をローンチ対象に含めた場合のみ出す（line-availability.ts が単一判定）。 */}
          {isLineLoginEnabled() && (
            <a
              href={`/api/auth/line?redirect=${encodeURIComponent(redirect)}`}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-lg text-white font-bold hover:opacity-90 transition-opacity"
              style={{ backgroundColor: '#06C755' }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M24 10.304C24 4.612 18.624.11 12 .11S0 4.612 0 10.304c0 5.04 4.47 9.262 10.51 10.058.41.088.968.27 1.11.618.126.316.082.81.04 1.129l-.18 1.068c-.054.33-.252 1.286 1.126.701 1.378-.585 7.438-4.382 10.148-7.502C24.648 14.312 24 12.392 24 10.304" />
              </svg>
              LINEでログイン
            </a>
          )}

          <Button
            variant="ghost"
            size="lg"
            fullWidth
            className="mt-3"
            onClick={startGoogleLogin}
            disabled={!clientReady || authBusy}
          >
            <svg width="18" height="18" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>
            {isGoogleSigningIn ? 'Googleへ移動中...' : 'Googleでログイン'}
          </Button>

          <div className="mt-4 text-center">
            <Link href={`/auth/forgot-password?redirect=${encodeURIComponent(redirect)}`} className="text-sm text-sky-700 hover:underline">
              パスワードをお忘れの方
            </Link>
          </div>

          <div className="mt-4 text-center">
            <p className="text-sm text-gray-500">
              アカウントをお持ちでない方は
              <Link href={`/auth/signup?redirect=${encodeURIComponent(redirect)}`} className="text-sky-700 underline ml-1">
                新規登録
              </Link>
            </p>
          </div>

          <div className="mt-4 text-center">
            <Link href="/search" className="text-sm text-gray-500 hover:underline">
              施設を探す
            </Link>
          </div>

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </>
  );
}
