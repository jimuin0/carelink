/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';
import ShopFaqPage, { metadata } from '../page';
import { PUBLIC_SHOP_FAQ } from '@/lib/shop-faq';
import { SHOP_LINE_ADD_FRIEND_URL } from '@/lib/line-official';

const items = PUBLIC_SHOP_FAQ.flatMap(section => section.items);

test('全ての質問と答えを、折りたたまずに #id で開ける形で見せる', () => {
  const { container } = render(<ShopFaqPage />);
  expect(items.length).toBeGreaterThan(15);
  for (const item of items) {
    const target = container.querySelector(`[id="${item.id}"]`) as HTMLElement;
    expect(within(target).getByRole('heading', { name: item.q })).toBeVisible();
    expect(within(target).getByText(item.a)).toBeVisible();
  }
  expect(container.querySelector('details')).toBeNull();
});

test('質問の一覧は、全ての答えへ飛べる', () => {
  render(<ShopFaqPage />);
  const links = within(screen.getByRole('navigation', { name: '質問の一覧' })).getAllByRole('link');
  expect(links.map(link => link.getAttribute('href'))).toEqual(items.map(item => `#${item.id}`));
});

test('相談先を示し、ページ名を持ち、<main> はレイアウトに任せる', () => {
  render(<ShopFaqPage />);
  expect(screen.getByRole('link', { name: 'LINEで相談する（店舗の方向け）' })).toHaveAttribute('href', SHOP_LINE_ADD_FRIEND_URL);
  expect(screen.getByRole('link', { name: 'お問い合わせフォーム' })).toHaveAttribute('href', '/contact');
  expect(screen.queryByRole('main')).toBeNull();
  expect(metadata.alternates?.canonical).toBe('/register/faq');
});
