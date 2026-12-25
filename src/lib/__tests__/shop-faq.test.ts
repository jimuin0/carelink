/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { ADMIN_SHOP_FAQ, PUBLIC_SHOP_FAQ, SHOP_FAQ_IDS, shopFaqUrl } from '../shop-faq';
import { lineSupportKnowledge } from '../line-support-knowledge';

const publicItems = PUBLIC_SHOP_FAQ.flatMap(section => section.items);
const adminItems = ADMIN_SHOP_FAQ.flatMap(section => section.items);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (name === '__tests__' || path.endsWith('src/app/admin/help')) return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [readFileSync(path, 'utf8')] : [];
  });
}

test('id は重複せず、URL の # の後にそのまま書ける', () => {
  const ids = [...publicItems, ...adminItems.filter(item => !publicItems.some(other => other.id === item.id))].map(item => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[a-z][a-z-]*[a-z]$/);
  expect(shopFaqUrl('photo-change')).toBe('https://carelink-jp.com/register/faq#photo-change');
});

// LINE で送ったリンクは後から開かれる。id を消す・変えると、送信済みのリンクが答えに着かなくなる。
test('公開した id は減らさない', () => {
  expect(SHOP_FAQ_IDS).toEqual(expect.arrayContaining([
    'fee', 'industries', 'documents-later', 'documents', 'publish-timing', 'photos', 'multiple-shops', 'publish', 'staff-hours', 'menu-add',
    'photo-change', 'shop-info-change', 'menu-change', 'booking-approve', 'booking-calendar', 'no-show', 'sales', 'coupon', 'notification',
    'password', 'pause', 'withdrawal',
  ]));
});

test('公開ページと管理画面で、出す質問を分ける', () => {
  expect(publicItems.map(item => item.id)).toEqual(SHOP_FAQ_IDS);
  expect(publicItems.some(item => item.id === 'paid-options')).toBe(false);
  expect(adminItems.some(item => item.id === 'paid-options')).toBe(true);
  expect(adminItems.some(item => item.id === 'documents-later')).toBe(false);
  expect(ADMIN_SHOP_FAQ.every(section => section.items.length > 0)).toBe(true);
});

test('「」で示すボタン名・欄名は、実際の画面にある', () => {
  const root = join(process.cwd(), 'src');
  const screens = [...sources(join(root, 'app/admin')), ...sources(join(root, 'components/admin')), ...sources(join(root, 'app/auth')),
    readFileSync(join(root, 'lib/booking-status.ts'), 'utf8')].join('\n');
  const terms = [...new Set([...publicItems, ...adminItems].flatMap(item => [...item.a.matchAll(/「([^」]+)」/g)].map(match => match[1])))];
  expect(terms.length).toBeGreaterThan(20);
  expect(terms.filter(term => !screens.includes(term))).toEqual([]);
  expect(screens.includes('存在しないボタン名')).toBe(false);
});

test('LINE の返信案には、公開ページと同じ質問と答えを渡す', () => {
  expect(lineSupportKnowledge('a'.repeat(40)).facts.faq).toEqual(publicItems.map(({ id, q, a }) => ({ id, question: q, answer: a })));
});
