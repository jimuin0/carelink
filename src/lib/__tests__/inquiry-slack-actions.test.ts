/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
jest.mock('../slack', () => ({ ...jest.requireActual('../slack'), postToSlack: jest.fn() }));
jest.mock('../audit-logger', () => ({ writeAuditLog: jest.fn() }));
jest.mock('../alert', () => ({ ...jest.requireActual('../alert'), alertCaughtError: jest.fn() }));
import { postToSlack } from '../slack';
import { writeAuditLog } from '../audit-logger';
import { alertCaughtError } from '../alert';
import { buildInquiryResolveBlocks, findResolvedLabel, inquiryAdminLink, postInquiryResolveButtons, postInquiryResolveTestButton, resolveInquiryFromSlack, TEST_INQUIRY_ID, INQUIRY_RESOLVE_ACTION_ID, MAX_BUTTON_ITEMS, RETRY_WAIT_MS, BUTTON_POST_BUDGET_MS } from '../inquiry-slack-actions';

const ID = '00000000-0000-4000-8000-000000000001';
const ACTOR = '00000000-0000-4000-8000-0000000000aa';
const RESPONSE_URL = 'https://hooks.slack.com/actions/T/1/abc';
const URL_ADMIN = 'https://carelink-jp.com/admin/inquiries';

type Result = { data: unknown; error: unknown };
function fakeDb(lookup: Result, rpc: Result = { data: { resolved_at: '2026-11-27T00:00:00Z' }, error: null }, contact: () => Promise<Result> = () => Promise.resolve({ data: null, error: null })) {
  const calls: { eq: unknown[][]; rpc: unknown[]; contactEq: unknown[][] } = { eq: [], rpc: [], contactEq: [] };
  const builder = {
    select: () => builder,
    eq: (...args: unknown[]) => { calls.eq.push(args); return builder; },
    limit: () => Promise.resolve(lookup),
  };
  const contactBuilder = {
    select: () => contactBuilder,
    eq: (...args: unknown[]) => { calls.contactEq.push(args); return contactBuilder; },
    maybeSingle: () => contact(),
  };
  const db = {
    from: jest.fn((table: string) => (table === 'contacts' ? contactBuilder : builder)),
    rpc: jest.fn((...args: unknown[]) => { calls.rpc = args; return Promise.resolve(rpc); }),
  };
  return { db: db as never, calls, raw: db };
}

const fetchMock = jest.fn();
function slackUser(user: unknown, ok = true) {
  // users.info など Web API は HTTP 成功で返す。response_url は HTTP の成功を返さない（＝届かない扱い）ままにする
  fetchMock.mockImplementation((url: string) => Promise.resolve({ ok: !url.startsWith('https://hooks.slack.com/'), json: () => Promise.resolve(url.includes('users.info') ? { ok, user } : { ok: true }) }));
}
const respondedBody = () => {
  const call = fetchMock.mock.calls.find(([url]) => url === RESPONSE_URL);
  return call ? JSON.parse(call[1].body) : null;
};
const respondedText = () => respondedBody()?.text as string | null ?? null;
const SUMMARY = '✅ お問い合わせを解決済みにしました。明日から通知に出ません。';

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = fetchMock as never;
  process.env.SLACK_BOT_TOKEN = 'xoxb-test';
});

describe('buildInquiryResolveBlocks', () => {
  test('1件ごとに本文とボタン（値＝問い合わせ id）を並べ、最後に管理画面へのリンクを置く', () => {
    const blocks = buildInquiryResolveBlocks([{ id: ID, label: '山田様・9/19受付' }], URL_ADMIN);
    expect(blocks).toHaveLength(5);
    // 見出しは Slack の見出し部品・説明は書式を解釈させない文（「*太字*」の記号を使わない＝日本語と隣り合っても崩れない）
    expect(blocks[0]).toEqual({ type: 'header', text: { type: 'plain_text', text: '未完了のお問い合わせ', emoji: true } });
    expect(blocks[1]).toEqual({ type: 'section', text: { type: 'plain_text', text: expect.stringContaining('解決済みにする'), emoji: false } });
    expect(JSON.stringify(blocks)).not.toContain('*');
    expect(blocks[2]).toEqual({ type: 'section', text: { type: 'plain_text', text: '山田様・9/19受付', emoji: false } });
    expect(blocks[3]).toEqual({ type: 'actions', elements: [expect.objectContaining({ action_id: INQUIRY_RESOLVE_ACTION_ID, value: ID, style: 'primary' })] });
    expect(JSON.stringify(blocks[4])).toContain(URL_ADMIN);
    expect(JSON.stringify(blocks[0])).not.toContain('1/1');
  });

  test('名前に Slack の書式・メンションが書かれていても plain_text で文字どおり出す（Codex 指摘 PR996-07）', () => {
    const label = '*確認用*<!channel>様';
    const blocks = buildInquiryResolveBlocks([{ id: ID, label }], URL_ADMIN);
    expect(blocks[2]).toEqual({ type: 'section', text: { type: 'plain_text', text: label, emoji: false } });
  });

  test('1通は上限件数まで（Slack の 50 ブロック上限内）で、複数通のときは見出しに通し番号を付ける', () => {
    const lines = Array.from({ length: MAX_BUTTON_ITEMS + 3 }, (_, i) => ({ id: ID, label: `件${i}` }));
    const blocks = buildInquiryResolveBlocks(lines, URL_ADMIN, { index: 2, total: 3 });
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(blocks).toHaveLength(MAX_BUTTON_ITEMS * 2 + 3);
    expect(JSON.stringify(blocks[0])).toContain('2/3');
  });
});

describe('postInquiryResolveButtons', () => {
  test('0件なら送らない', async () => {
    await expect(postInquiryResolveButtons([], URL_ADMIN)).resolves.toBe(false);
    expect(postToSlack).not.toHaveBeenCalled();
  });
  test('送信結果を返し、失敗・例外でも throw しない', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: true });
    await expect(postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN)).resolves.toBe(true);
    expect((postToSlack as jest.Mock).mock.calls[0][0].blocks).toHaveLength(5);
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'x' }).mockResolvedValueOnce({ ok: false, error: 'x' });
    const failing = postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN);
    await jest.advanceTimersByTimeAsync(RETRY_WAIT_MS);
    await expect(failing).resolves.toBe(false);
    jest.useRealTimers();
    (postToSlack as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    await expect(postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN)).resolves.toBe(false);
  });

  test('一時的な失敗（429）は待って 1 回だけ送り直し、欠けずに送れる（Codex 指摘 PR996-04）', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'http_429' }).mockResolvedValueOnce({ ok: true });
    const sending = postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN);
    await jest.advanceTimersByTimeAsync(RETRY_WAIT_MS);
    await expect(sending).resolves.toBe(true);
    expect(postToSlack).toHaveBeenCalledTimes(2);
    expect((postToSlack as jest.Mock).mock.calls[1][0].blocks).toEqual((postToSlack as jest.Mock).mock.calls[0][0].blocks);
    jest.useRealTimers();
  });

  test.each([[3, 3000], [20, 20_000]])('429 で Retry-After=%i 秒なら %i ms 待ってから送り直す', async (sec, waitMs) => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'http_429', retryAfterSec: sec }).mockResolvedValueOnce({ ok: true });
    const sending = postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN);
    await jest.advanceTimersByTimeAsync(waitMs - 1);
    expect(postToSlack).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(sending).resolves.toBe(true);
    expect(postToSlack).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  test('待ち指定が締め切りを超えるなら、送り直さずに終える（cron の実行上限内に収める・Codex 指摘 PR996-05）', async () => {
    (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'http_429', retryAfterSec: 120 });
    const lines = Array.from({ length: MAX_BUTTON_ITEMS * 2 + 1 }, (_, i) => ({ id: ID, label: `件${i}` }));
    await expect(postInquiryResolveButtons(lines, URL_ADMIN)).resolves.toBe(false);
    expect(postToSlack).toHaveBeenCalledTimes(1);
    (postToSlack as jest.Mock).mockReset();
  });

  test('送信の通信時間も締め切りに数え、締め切りまでに送れない通は送らない（Codex 指摘 PR996-05 6回目）', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 9_000)));
    const lines = Array.from({ length: MAX_BUTTON_ITEMS * 4 }, (_, i) => ({ id: ID, label: `件${i}` }));
    const sending = postInquiryResolveButtons(lines, URL_ADMIN);
    await jest.advanceTimersByTimeAsync(BUTTON_POST_BUDGET_MS * 2);
    await expect(sending).resolves.toBe(false);
    // 0s・9s・18s に送り始める（3通目は 18+10=28s ≤ 30s）。4通目は 27+10 > 30 なので送らない
    expect(postToSlack).toHaveBeenCalledTimes(3);
    (postToSlack as jest.Mock).mockReset();
    jest.useRealTimers();
  });

  test('待ったあと起床が遅れて締め切りに足りなければ、送り直さない', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'http_429', retryAfterSec: 19 });
    const realNow = Date.now;
    const start = realNow();
    let skew = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    const sending = postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN);
    await Promise.resolve();
    skew = 2_000; // 起床が 2 秒遅れた
    await jest.advanceTimersByTimeAsync(19_000);
    await expect(sending).resolves.toBe(false);
    expect(postToSlack).toHaveBeenCalledTimes(1);
    expect(start).toBeGreaterThan(0);
    (Date.now as jest.Mock).mockRestore();
    jest.useRealTimers();
  });

  test('待ちは通をまたいで締め切りで数え、届かないならそこで終える', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock)
      .mockResolvedValueOnce({ ok: false, error: 'http_429', retryAfterSec: 15 }).mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'http_429', retryAfterSec: 15 });
    const lines = Array.from({ length: MAX_BUTTON_ITEMS * 2 + 1 }, (_, i) => ({ id: ID, label: `件${i}` }));
    const sending = postInquiryResolveButtons(lines, URL_ADMIN);
    await jest.advanceTimersByTimeAsync(15_000);
    await expect(sending).resolves.toBe(false);
    expect(postToSlack).toHaveBeenCalledTimes(3);
    (postToSlack as jest.Mock).mockReset();
    jest.useRealTimers();
  });

  test('送り直しても 429 なら、残りの通は送らずに終える（翌朝の通知に残る）', async () => {
    jest.useFakeTimers();
    (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'http_429', retryAfterSec: 5 });
    const lines = Array.from({ length: MAX_BUTTON_ITEMS * 2 + 1 }, (_, i) => ({ id: ID, label: `件${i}` }));
    const sending = postInquiryResolveButtons(lines, URL_ADMIN);
    await jest.advanceTimersByTimeAsync(BUTTON_POST_BUDGET_MS * 2);
    await expect(sending).resolves.toBe(false);
    expect(postToSlack).toHaveBeenCalledTimes(2);
    (postToSlack as jest.Mock).mockReset();
    jest.useRealTimers();
  });

  test.each(['preview_read_only', 'not_configured', 'no_channel'])('送り直しても変わらない失敗（%s）は送り直さない', async (error) => {
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error });
    await expect(postInquiryResolveButtons([{ id: ID, label: 'a' }], URL_ADMIN)).resolves.toBe(false);
    expect(postToSlack).toHaveBeenCalledTimes(1);
  });

  test('上限を超えたら分けて送り、全件にボタンが付く（Codex 指摘 PR996-03）', async () => {
    (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
    const lines = Array.from({ length: MAX_BUTTON_ITEMS * 2 + 1 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, label: `件${i}` }));
    await expect(postInquiryResolveButtons(lines, URL_ADMIN)).resolves.toBe(true);
    expect(postToSlack).toHaveBeenCalledTimes(3);
    const values = (postToSlack as jest.Mock).mock.calls.flatMap(([opts]) => (opts.blocks as { elements?: { value?: string; action_id?: string }[] }[]).flatMap((b) => b.elements ?? []).filter((e) => e.action_id === INQUIRY_RESOLVE_ACTION_ID).map((e) => e.value));
    expect(values).toEqual(lines.map((l) => l.id));
    (postToSlack as jest.Mock).mockReset();
  });
});

describe('postInquiryResolveTestButton', () => {
  test('テスト用 ID のボタン 1 つだけを送り、送信結果を返す（失敗・例外でも throw しない）', async () => {
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: true });
    await expect(postInquiryResolveTestButton(URL_ADMIN)).resolves.toBe(true);
    const blocks = (postToSlack as jest.Mock).mock.calls[0][0].blocks as { elements?: { value?: string; action_id?: string }[] }[];
    const values = blocks.flatMap((b) => b.elements ?? []).filter((e) => e.action_id === INQUIRY_RESOLVE_ACTION_ID).map((e) => e.value);
    expect(values).toEqual([TEST_INQUIRY_ID]);
    expect(JSON.stringify(blocks)).toContain('【テスト】');
    (postToSlack as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'x' });
    await expect(postInquiryResolveTestButton(URL_ADMIN)).resolves.toBe(false);
    (postToSlack as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    await expect(postInquiryResolveTestButton(URL_ADMIN)).resolves.toBe(false);
  });
});

describe('resolveInquiryFromSlack', () => {
  const payload = { user: { id: 'U1' }, response_url: RESPONSE_URL };

  test('テスト用 ID は押した人の確認までを行い、問い合わせを変えずに test_ok を返す', async () => {
    slackUser({ profile: { email: 'admin@example.invalid' } });
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, payload, TEST_INQUIRY_ID)).resolves.toBe('test_ok');
    expect(raw.rpc).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
    expect(respondedText()).toContain('テスト成功');
  });

  test('テスト用 ID でも管理者でなければ not_admin', async () => {
    slackUser({ profile: { email: 'someone@example.invalid' } });
    const { db } = fakeDb({ data: [], error: null });
    await expect(resolveInquiryFromSlack(db, payload, TEST_INQUIRY_ID)).resolves.toBe('not_admin');
  });

  test('Slack のメールが運営管理者1人に一致すれば、管理画面と同じ RPC で解決済みにし、監査ログを残す', async () => {
    slackUser({ profile: { email: ' Admin@Example.invalid ' } });
    const { db, calls } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('resolved');
    expect(calls.eq).toEqual([['email_canonical', 'admin@example.invalid'], ['is_platform_admin', true]]);
    expect(calls.rpc).toEqual(['manage_platform_control_atomic', { p_actor_id: ACTOR, p_record_id: ID, p_kind: 'ticket:update', p_values: { ticket_status: 'resolved' } }]);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ userId: ACTOR, tableName: 'contacts', recordId: ID, newValues: expect.objectContaining({ ticket_status: 'resolved', via: 'slack', resolved_at: '2026-11-27T00:00:00Z' }) }));
    expect(respondedText()).toContain('解決済みにしました');
    const usersInfo = fetchMock.mock.calls.find(([url]) => String(url).includes('users.info'));
    expect(usersInfo[1].headers.Authorization).toBe('Bearer xoxb-test');
  });

  test('Gmail のドット・+タグは DB の email_canonical と同じ規則で揃えて照合する（Codex 指摘 PR996-02）', async () => {
    slackUser({ profile: { email: 'Admin.Example+tag@gmail.com' } });
    const { db, calls } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('resolved');
    expect(calls.eq[0]).toEqual(['email_canonical', 'adminexample@gmail.com']);
  });

  test('RPC が resolved_at を返さなくても解決扱いにする', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db } = fakeDb({ data: [{ id: ACTOR }], error: null }, { data: null, error: null });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('resolved');
    expect((writeAuditLog as jest.Mock).mock.calls[0][0].newValues.resolved_at).toBeNull();
  });

  test.each([
    ['id が無い', payload, undefined],
    ['id が UUID でない', payload, 'not-a-uuid'],
    ['押した人が分からない', { response_url: RESPONSE_URL }, ID],
  ])('%s → invalid（DB を触らない）', async (_l, p, id) => {
    const { db, raw } = fakeDb({ data: [], error: null });
    await expect(resolveInquiryFromSlack(db, p, id)).resolves.toBe('invalid');
    expect(raw.from).not.toHaveBeenCalled();
    expect(raw.rpc).not.toHaveBeenCalled();
  });

  test.each([
    ['users.info が失敗', () => slackUser(undefined, false)],
    ['users.info の ok が真偽値でない（"true"）', () => fetchMock.mockImplementation((url: string) => Promise.resolve({ ok: true, json: () => Promise.resolve(url.includes('users.info') ? { ok: 'true', user: { profile: { email: 'a@example.invalid' } } } : { ok: true }) }))],
    ['退会済み', () => slackUser({ deleted: true, profile: { email: 'a@example.invalid' } })],
    ['bot', () => slackUser({ is_bot: true, profile: { email: 'a@example.invalid' } })],
    ['メールが空', () => slackUser({ profile: { email: '  ' } })],
    ['メール欄が無い', () => slackUser({})],
    ['通信例外', () => fetchMock.mockImplementation((url: string) => url.includes('users.info') ? Promise.reject(new Error('x')) : Promise.resolve({}))],
    // HTTP が失敗なら本文が ok:true でも本人確認を打ち切る（Codex 指摘 SLACK-09）
    ['users.info が HTTP 503 で本文は ok:true', () => fetchMock.mockImplementation((url: string) => Promise.resolve({ ok: !url.includes('users.info'), status: 503, json: () => Promise.resolve({ ok: true, user: { profile: { email: 'a@example.invalid' } } }) }))],
  ])('%s → no_email（何も変えない）', async (_l, setup) => {
    setup();
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('no_email');
    expect(raw.rpc).not.toHaveBeenCalled();
  });

  test('SLACK_BOT_TOKEN が無ければ no_email', async () => {
    delete process.env.SLACK_BOT_TOKEN;
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('no_email');
    expect(raw.rpc).not.toHaveBeenCalled();
  });

  test.each([
    ['一致なし', { data: [], error: null }, 'not_admin'],
    ['null', { data: null, error: null }, 'not_admin'],
    ['複数一致', { data: [{ id: ACTOR }, { id: ID }], error: null }, 'not_admin'],
    ['検索失敗', { data: null, error: { message: 'x' } }, 'failed'],
  ])('管理者の検索が%s → %s（RPC を呼ばない）', async (_l, lookup, expected) => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db, raw } = fakeDb(lookup);
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe(expected);
    expect(raw.rpc).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
    expect(respondedText()).toBeTruthy();
  });

  test.each([
    ['P0002', 'not_found'],
    ['42501', 'not_admin'],
    ['XX000', 'failed'],
    [undefined, 'failed'],
  ])('RPC が %s → %s（監査ログを残さない）', async (code, expected) => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db } = fakeDb({ data: [{ id: ACTOR }], error: null }, { data: null, error: { code } });
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe(expected);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  describe('解決の結果は元のメッセージのスレッドに、対象の名前つきで返す（2026年12月11日 神原さん指示）', () => {
    const blocks = buildInquiryResolveBlocks([{ id: ID, label: '池田 拓郎様・9/22受付' }, { id: TEST_INQUIRY_ID, label: '別の人' }], URL_ADMIN);
    const inThread = { ...payload, channel: { id: 'C1' }, message: { ts: '111.222', blocks } };

    test('解決済みにしたら、押したボタンの名前を添えてスレッドに返し、押した人だけの返事は送らない', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, inThread, ID)).resolves.toBe('resolved');
      const opts = (postToSlack as jest.Mock).mock.calls[0][0];
      expect(opts).toMatchObject({ channel: 'C1', thread_ts: '111.222' });
      expect(opts.text).toBe(SUMMARY);
      expect(opts.blocks[0]).toEqual({ type: 'section', text: { type: 'plain_text', text: '✅ 池田 拓郎様・9/22受付 を解決済みにしました。明日から通知に出ません。', emoji: false } });
      expect(opts.blocks[1].elements[0].text).toBe('受付番号 00000000-0000-4000-8000-000000000001・<https://carelink-jp.com/admin/inquiries?id=00000000-0000-4000-8000-000000000001|管理画面で開く>');
      expect(opts.blocks[2].elements[0].text).toBe('対応：<@U1>');
      expect(respondedText()).toBeNull();
    });

    test('スレッドの中のボタンなら、そのスレッドの親に返す', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { ...inThread, message: { ts: '333.444', thread_ts: '111.000', blocks } }, ID);
      expect((postToSlack as jest.Mock).mock.calls[0][0].thread_ts).toBe('111.000');
    });

    test('テストのボタンもスレッドに返す', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, inThread, TEST_INQUIRY_ID)).resolves.toBe('test_ok');
      expect((postToSlack as jest.Mock).mock.calls[0][0].text).toContain('テスト成功');
      expect(respondedText()).toBeNull();
    });

    test('押した人の ID が Slack の形でなければ、入口で捨てて何もしない（メンションにも使わない）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, { ...inThread, user: { id: '<!channel>' } }, ID)).resolves.toBe('invalid');
      expect(raw.rpc).not.toHaveBeenCalled();
      expect(postToSlack).not.toHaveBeenCalled();
    });

    test.each([
      ['スレッドへの投稿が失敗', { ok: false, error: 'not_in_channel' }],
      ['スレッドへの投稿が例外', new Error('down')],
    ])('%s したら、response_url でスレッドに返し、それも届かなければ押した人にだけ知らせる', async (_name, result) => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      if (result instanceof Error) (postToSlack as jest.Mock).mockRejectedValue(result);
      else (postToSlack as jest.Mock).mockResolvedValue(result);
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, inThread, ID)).resolves.toBe('resolved');
      const calls = fetchMock.mock.calls.filter(([url]) => url === RESPONSE_URL).map(([, init]) => JSON.parse(init.body));
      // 1通目：スレッドへ全員に見える返信（Codex 指摘 SLACK-08）。模擬応答は HTTP の成功を返さないので届かない扱い
      expect(calls[0]).toMatchObject({ response_type: 'in_channel', replace_original: false, thread_ts: '111.222', text: SUMMARY });
      expect(calls[0].blocks[1].elements[0].text).toBe('受付番号 00000000-0000-4000-8000-000000000001・<https://carelink-jp.com/admin/inquiries?id=00000000-0000-4000-8000-000000000001|管理画面で開く>');
      // 2通目：押した人だけに。受付番号のリンクも添える（Codex 指摘 SLACK-07）
      expect(calls[1]).toMatchObject({ response_type: 'ephemeral', text: SUMMARY });
      expect(calls[1].blocks).toEqual([
        { type: 'section', text: { type: 'plain_text', text: '✅ 池田 拓郎様・9/22受付 を解決済みにしました。明日から通知に出ません。', emoji: false } },
        { type: 'context', elements: [{ type: 'mrkdwn', text: '受付番号 00000000-0000-4000-8000-000000000001・<https://carelink-jp.com/admin/inquiries?id=00000000-0000-4000-8000-000000000001|管理画面で開く>' }] },
      ]);
    });

    test('bot が投稿できなくても response_url でスレッドに返せたら、押した人だけの返事は送らない（Codex 指摘 SLACK-08）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'not_in_channel' });
      fetchMock.mockImplementation((url: string) => Promise.resolve(url === RESPONSE_URL
        ? { ok: true, json: () => Promise.resolve({}) }
        : { ok: true, json: () => Promise.resolve(url.includes('users.info') ? { ok: true, user: { profile: { email: 'a@example.invalid' } } } : { ok: true }) }));
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, inThread, ID)).resolves.toBe('resolved');
      const calls = fetchMock.mock.calls.filter(([url]) => url === RESPONSE_URL).map(([, init]) => JSON.parse(init.body));
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ response_type: 'in_channel', thread_ts: '111.222' });
    });

    test('名前に Slack の書式・メンションが書かれていても、書式として解釈される text には入れない（Codex 指摘 SLACK-01）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'not_in_channel' });
      const evil = buildInquiryResolveBlocks([{ id: ID, label: '*例示* <!here>' }], URL_ADMIN);
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { ...inThread, message: { ts: '1.2', blocks: evil } }, ID);
      const opts = (postToSlack as jest.Mock).mock.calls[0][0];
      expect(opts.text).not.toContain('<!here>');
      expect(opts.blocks[0].text).toEqual({ type: 'plain_text', text: '✅ *例示* <!here> を解決済みにしました。明日から通知に出ません。', emoji: false });
      expect(respondedText()).not.toContain('<!here>');
      expect(respondedBody().blocks[0].text.type).toBe('plain_text');
    });

    test('スレッドに送れず response_url も無ければ、chat.postEphemeral で押した本人にだけ知らせる（Codex 指摘 SLACK-02）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'not_in_channel' });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, { ...inThread, response_url: undefined }, ID)).resolves.toBe('resolved');
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/chat.postEphemeral'));
      expect(call[1].headers.Authorization).toBe('Bearer xoxb-test');
      const body = JSON.parse(call[1].body);
      expect(body).toMatchObject({ channel: 'C1', user: 'U1', text: SUMMARY });
      expect(body.blocks[0].text.text).toContain('池田 拓郎様');
    });

    test('失敗の理由も、response_url が無ければ chat.postEphemeral で本人にだけ返す', async () => {
      slackUser({ profile: { email: 'someone@example.invalid' } });
      const { db } = fakeDb({ data: [], error: null });
      await resolveInquiryFromSlack(db, { ...inThread, response_url: undefined }, ID);
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/chat.postEphemeral'));
      expect(JSON.parse(call[1].body)).toMatchObject({ channel: 'C1', user: 'U1' });
      expect(JSON.parse(call[1].body).blocks).toBeUndefined();
    });

    test('元のメッセージの場所が分からなければ、押した人にだけ知らせる（名前が取れなければ ID の先頭で示す）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { ...payload, channel: { id: 'C1' } }, ID);
      expect(postToSlack).not.toHaveBeenCalled();
      expect(respondedText()).toBe(SUMMARY);
      expect(respondedBody().blocks[0].text.text).toBe('✅ 問い合わせ（ID 00000000） を解決済みにしました。明日から通知に出ません。');
    });

    test('失敗の理由はスレッドに出さず、押した人にだけ返す', async () => {
      slackUser({ profile: { email: 'someone@example.invalid' } });
      const { db } = fakeDb({ data: [], error: null });
      await expect(resolveInquiryFromSlack(db, inThread, ID)).resolves.toBe('not_admin');
      expect(postToSlack).not.toHaveBeenCalled();
      expect(respondedText()).toContain('運営管理者だけ');
    });
  });

  describe('replyInThreadViaResponseUrl（Codex 指摘 SLACK-08）', () => {
    const slack = jest.requireActual('../slack');

    test('response_url に in_channel・thread_ts つきで送り、HTTP の成功で true', async () => {
      fetchMock.mockResolvedValue({ ok: true });
      await expect(slack.replyInThreadViaResponseUrl(RESPONSE_URL, '1.2', 't', [{ type: 'divider' }])).resolves.toBe(true);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ response_type: 'in_channel', replace_original: false, thread_ts: '1.2', text: 't', blocks: [{ type: 'divider' }] });
    });

    test.each([
      ['HTTP が失敗', () => fetchMock.mockResolvedValue({ ok: false })],
      ['通信例外', () => fetchMock.mockRejectedValue(new Error('down'))],
    ])('%s なら false で throw しない', async (_name, setup) => {
      setup();
      await expect(slack.replyInThreadViaResponseUrl(RESPONSE_URL, '1.2', 't', [])).resolves.toBe(false);
    });

    // 受信 JSON の値は文字列とは限らない（Codex 指摘 SLACK-10）
    test.each([[undefined], ['https://evil.example/hook'], [123], [null], [{}]])('Slack の送り先でない値（%p）には送らない', async (url) => {
      await expect(slack.replyInThreadViaResponseUrl(url, '1.2', 't', [])).resolves.toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('公開閲覧専用の Preview では送らない', async () => {
      const env = process.env.VERCEL_ENV;
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      process.env.VERCEL_ENV = 'preview';
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      try {
        await expect(slack.replyInThreadViaResponseUrl(RESPONSE_URL, '1.2', 't', [])).resolves.toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        if (env === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = env;
        if (key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = key;
      }
    });
  });

  describe('inquiryAdminLink（Codex 指摘 SLACK-07）', () => {
    const original = process.env.NEXT_PUBLIC_BASE_URL;
    afterEach(() => {
      if (original === undefined) delete process.env.NEXT_PUBLIC_BASE_URL; else process.env.NEXT_PUBLIC_BASE_URL = original;
    });

    test('受付番号の全文と、その1件を開くリンクを返す（末尾の / は1つにまとめる）', () => {
      process.env.NEXT_PUBLIC_BASE_URL = 'https://staging.example.invalid/';
      expect(inquiryAdminLink(ID)).toBe(`受付番号 ${ID}・<https://staging.example.invalid/admin/inquiries?id=${ID}|管理画面で開く>`);
    });

    test('UUID の形でなければ null（Slack の書式に任意の文字を入れない）', () => {
      expect(inquiryAdminLink('<!channel>')).toBeNull();
    });

    test('先頭8文字が同じでも、リンクは別々になる', () => {
      const other = '00000000-0000-4000-8000-000000000002';
      expect(inquiryAdminLink(ID)).not.toBe(inquiryAdminLink(other));
    });
  });

  describe('respondToSlackAction は Slack が受け付けたかまで確かめ、だめなら次の経路を試す（Codex 指摘 SLACK-02）', () => {
    const slack = jest.requireActual('../slack');
    const ephemeralCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/chat.postEphemeral'));

    test('response_url が受け付ければ true で、chat.postEphemeral は呼ばない', async () => {
      fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ ok: true }) });
      await expect(slack.respondToSlackAction(RESPONSE_URL, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(true);
      expect(ephemeralCalls()).toHaveLength(0);
    });

    test.each([
      ['response_url が HTTP 404', () => fetchMock.mockImplementation((url: string) => Promise.resolve(url === RESPONSE_URL ? { ok: false, json: () => Promise.resolve({}) } : { ok: true, json: () => Promise.resolve({ ok: true }) }))],
      ['response_url が通信例外', () => fetchMock.mockImplementation((url: string) => (url === RESPONSE_URL ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })))],
    ])('%s なら chat.postEphemeral で届けて true', async (_name, setup) => {
      setup();
      await expect(slack.respondToSlackAction(RESPONSE_URL, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(true);
      expect(ephemeralCalls()).toHaveLength(1);
    });

    test.each([['"false"'], ['1'], ['{}']])('Slack の ok が真偽値の true でなければ（%s）届いたとみなさない（Codex 指摘 SLACK-06）', async (raw) => {
      fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ ok: JSON.parse(raw) }) });
      await expect(slack.respondToSlackAction(undefined, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(false);
    });

    test('HTTP が失敗なら本文が ok:true でも届いたとみなさない（Codex 指摘 SLACK-05）', async () => {
      fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve({ ok: true }) });
      await expect(slack.respondToSlackAction(undefined, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(false);
    });

    test.each([
      ['Slack が ok:false（no_permission）', () => fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ ok: false, error: 'no_permission' }) })],
      ['chat.postEphemeral が例外', () => fetchMock.mockRejectedValue(new Error('down'))],
    ])('%s なら false を返し、throw しない', async (_name, setup) => {
      setup();
      await expect(slack.respondToSlackAction(undefined, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(false);
    });

    test('トークン・channel・user のどれかが無ければ送らずに false', async () => {
      delete process.env.SLACK_BOT_TOKEN;
      await expect(slack.respondToSlackAction(undefined, 'x', { channel: 'C1', user: 'U1' })).resolves.toBe(false);
      process.env.SLACK_BOT_TOKEN = 'xoxb-test';
      await expect(slack.respondToSlackAction(undefined, 'x', { channel: 'C1' })).resolves.toBe(false);
      await expect(slack.respondToSlackAction(undefined, 'x', { user: 'U1' })).resolves.toBe(false);
      await expect(slack.respondToSlackAction(undefined, 'x')).resolves.toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('元のメッセージの場所と名前が欠けているとき', () => {
    test('channel・message が省かれても、container の場所でスレッドに返す（Codex 指摘 SLACK-03）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9' } }, ID);
      expect((postToSlack as jest.Mock).mock.calls[0][0]).toMatchObject({ channel: 'C9', thread_ts: '9.9' });
    });

    test.each([
      ['channel.id', { channel: { id: 'C7' } }],
      ['container.channel_id', { container: { channel_id: 'C7' } }],
    ])('時刻が無くスレッドに送れなくても、%s があれば本人に届ける（Codex 指摘 SLACK-02）', async (_name, where) => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await expect(resolveInquiryFromSlack(db, { user: { id: 'U1' }, ...where }, ID)).resolves.toBe('resolved');
      expect(postToSlack).not.toHaveBeenCalled();
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/chat.postEphemeral'));
      expect(JSON.parse(call[1].body)).toMatchObject({ channel: 'C7', user: 'U1', text: SUMMARY });
    });

    test('container がスレッドの中を指していれば、その親に返す', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9', thread_ts: '8.8' } }, ID);
      expect((postToSlack as jest.Mock).mock.calls[0][0].thread_ts).toBe('8.8');
    });

    test('失敗の理由も container の channel で本人に返す', async () => {
      slackUser({ profile: { email: 'someone@example.invalid' } });
      fetchMock.mockImplementation((url: string) => Promise.resolve({ ok: true, json: () => Promise.resolve(url.includes('users.info') ? { ok: true, user: { profile: { email: 'someone@example.invalid' } } } : { ok: true }) }));
      const { db } = fakeDb({ data: [], error: null });
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9' } }, ID);
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/chat.postEphemeral'));
      expect(JSON.parse(call[1].body)).toMatchObject({ channel: 'C9', user: 'U1' });
    });

    test('blocks が無ければ、DB の名前と受付日を毎朝の通知と同じ規則で出す（Codex 指摘 SLACK-04）', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db, calls } = fakeDb({ data: [{ id: ACTOR }], error: null }, undefined, () => Promise.resolve({ data: { name: '池田 拓郎', created_at: '2026-09-22T03:00:00Z' }, error: null }));
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9' } }, ID);
      expect(calls.contactEq).toEqual([['id', ID]]);
      expect((postToSlack as jest.Mock).mock.calls[0][0].blocks[0].text.text).toBe('✅ 池田 拓郎様・9/22受付 を解決済みにしました。明日から通知に出ません。');
    });

    test.each([
      ['行が無い', () => Promise.resolve({ data: null, error: null })],
      ['読み取りが例外', () => Promise.reject(new Error('down'))],
    ])('%s なら ID の先頭で示す（Codex 指摘 SLACK-07）', async (_name, contact) => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db } = fakeDb({ data: [{ id: ACTOR }], error: null }, undefined, contact as () => Promise<Result>);
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9' } }, ID);
      expect((postToSlack as jest.Mock).mock.calls[0][0].blocks[0].text.text).toBe('✅ 問い合わせ（ID 00000000） を解決済みにしました。明日から通知に出ません。');
    });

    test('テストのボタンでは DB を引かない', async () => {
      slackUser({ profile: { email: 'a@example.invalid' } });
      (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
      const { db, calls } = fakeDb({ data: [{ id: ACTOR }], error: null });
      await resolveInquiryFromSlack(db, { user: { id: 'U1' }, container: { channel_id: 'C9', message_ts: '9.9' } }, TEST_INQUIRY_ID);
      expect(calls.contactEq).toEqual([]);
    });
  });

  test('findResolvedLabel は押されたボタンの直前の本文だけを返す', () => {
    const blocks = buildInquiryResolveBlocks([{ id: ID, label: 'Aさん' }], URL_ADMIN);
    expect(findResolvedLabel(blocks, ID)).toBe('Aさん');
    expect(findResolvedLabel(blocks, TEST_INQUIRY_ID)).toBeNull();
    expect(findResolvedLabel(undefined, ID)).toBeNull();
    expect(findResolvedLabel([{ text: { text: '  ' } }, { type: 'actions', elements: [{ action_id: INQUIRY_RESOLVE_ACTION_ID, value: ID }] }], ID)).toBeNull();
    expect(findResolvedLabel([null, { type: 'actions', elements: [{ action_id: INQUIRY_RESOLVE_ACTION_ID, value: ID }] }], ID)).toBeNull();
    expect(findResolvedLabel([{}, null, { type: 'actions' }, { type: 'section' }], ID)).toBeNull();
    expect(findResolvedLabel([{}, { type: 'actions', elements: [null, { action_id: 'other', value: ID }] }], ID)).toBeNull();
  });

  test('response_url が Slack 以外・無しなら返事を送らない／送信失敗でも throw しない', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db } = fakeDb({ data: [], error: null });
    await resolveInquiryFromSlack(db, { user: { id: 'U1' }, response_url: 'https://evil.example/x' }, ID);
    await resolveInquiryFromSlack(db, { user: { id: 'U1' } }, ID);
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes('users.info'))).toBe(true);
    fetchMock.mockImplementation((url: string) => url.includes('users.info') ? Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, user: { profile: { email: 'a@example.invalid' } } }) }) : Promise.reject(new Error('down')));
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('not_admin');
  });

  test('公開閲覧専用の Preview では Slack を引かず、返事も送らない', async () => {
    jest.resetModules();
    jest.doMock('../preview-capabilities', () => ({ isPublicReadOnlyPreview: () => true }));
    const slack = await import('../slack');
    slackUser({ profile: { email: 'a@example.invalid' } });
    await expect(slack.getSlackUserEmail('U1')).resolves.toBeNull();
    await slack.respondToSlackAction(RESPONSE_URL, 'x');
    expect(fetchMock).not.toHaveBeenCalled();
    jest.dontMock('../preview-capabilities');
  });
});

describe('受信した値や更新の例外でも、押した本人に失敗を届ける（Codex 指摘 SLACK-10・SLACK-11）', () => {
  const payload = { user: { id: 'U1' }, channel: { id: 'C1' }, response_url: RESPONSE_URL };

  test('更新 RPC が例外なら failed を返し、押した本人に知らせる', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    raw.rpc.mockImplementation(() => Promise.reject(new Error('down')));
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('failed');
    const ephemeral = fetchMock.mock.calls.find(([url]) => String(url).includes('chat.postEphemeral'));
    expect(JSON.parse(ephemeral[1].body)).toMatchObject({ channel: 'C1', user: 'U1', text: expect.stringContaining('状態を確かめてください') });
  });

  test.each(['更新 RPC', '運営管理者の照会'])('%s の例外は、本人への返事とは別に、記録と運営への警報を1回だけ出す（PR1047-01）', async (where) => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    const error = new Error('down');
    if (where === '更新 RPC') raw.rpc.mockImplementation(() => Promise.reject(error));
    else raw.from.mockImplementation(() => { throw error; });
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(resolveInquiryFromSlack(db, payload, ID)).resolves.toBe('failed');
    expect(alertCaughtError).toHaveBeenCalledTimes(1);
    expect(alertCaughtError).toHaveBeenCalledWith('slack-action:inquiry_resolve', error, '/api/slack/interactions');
    expect(log).toHaveBeenCalledWith('[safeCaptureException:slack-action:inquiry_resolve]', 'down', expect.any(String));
    log.mockRestore();
  });

  test('例外ではない結果（成功・権限なし）では警報を出さない（PR1047-01）', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    await expect(resolveInquiryFromSlack(fakeDb({ data: [{ id: ACTOR }], error: null }).db, payload, ID)).resolves.toBe('resolved');
    await expect(resolveInquiryFromSlack(fakeDb({ data: [], error: null }).db, payload, ID)).resolves.toBe('not_admin');
    expect(alertCaughtError).not.toHaveBeenCalled();
  });

  test('response_url が数値でも例外にせず、本人には chat.postEphemeral で知らせる', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    (postToSlack as jest.Mock).mockResolvedValue({ ok: false, error: 'not_in_channel' });
    const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, { ...payload, message: { ts: '111.222' }, response_url: 123 as never }, ID)).resolves.toBe('resolved');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('chat.postEphemeral'))).toBe(true);
  });
});

describe('入口で値の形を確かめる（Codex 指摘 SLACK-14・SLACK-15）', () => {
  const { normalizeResolvePayload, notifyResolveFailure } = jest.requireActual('../inquiry-slack-actions');

  test('型や形の合わない値は捨て、正しい値（container 側）で元のスレッドに返す', async () => {
    slackUser({ profile: { email: 'a@example.invalid' } });
    (postToSlack as jest.Mock).mockResolvedValue({ ok: true });
    const { db } = fakeDb({ data: [{ id: ACTOR }], error: null });
    const raw = { user: { id: 'U1' }, channel: { id: 123 }, message: { ts: 5, thread_ts: 7 }, container: { channel_id: 'C9', message_ts: '9.9' } };
    await expect(resolveInquiryFromSlack(db, raw, ID)).resolves.toBe('resolved');
    expect((postToSlack as jest.Mock).mock.calls[0][0]).toMatchObject({ channel: 'C9', thread_ts: '9.9' });
  });

  test.each([null, 'x', [], { user: 'U1', channel: [], message: null, container: 1, response_url: 1 }])('どんな形でも例外にならない（%p）', (raw) => {
    expect(normalizeResolvePayload(raw)).toEqual({
      user: { id: undefined }, response_url: undefined, channel: { id: undefined },
      message: { ts: undefined, thread_ts: undefined, blocks: undefined },
      container: { channel_id: undefined, message_ts: undefined, thread_ts: undefined },
    });
  });

  test('ID が文字列でなければ invalid', async () => {
    const { db, raw } = fakeDb({ data: [{ id: ACTOR }], error: null });
    await expect(resolveInquiryFromSlack(db, { user: { id: 'U1' } }, 42)).resolves.toBe('invalid');
    expect(raw.from).not.toHaveBeenCalled();
  });

  test('処理を始める前の失敗では、押した本人にだけ失敗を返す。送れなくても throw しない', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    await notifyResolveFailure({ user: { id: 'U1' }, channel: { id: 'C1' }, response_url: 7 });
    const ephemeral = fetchMock.mock.calls.find(([url]) => String(url).includes('chat.postEphemeral'));
    expect(JSON.parse(ephemeral[1].body)).toMatchObject({ channel: 'C1', user: 'U1', text: expect.stringContaining('状態を確かめてください') });
    fetchMock.mockRejectedValue(new Error('down'));
    await expect(notifyResolveFailure({ user: { id: 'U1' }, container: { channel_id: 'C1' } })).resolves.toBeUndefined();
  });
});
