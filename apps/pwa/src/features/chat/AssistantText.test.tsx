// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { AssistantText } from './AssistantText';

afterEach(cleanup);

test('每级 Markdown 标题都作为聊天正文的小标题，支持加粗、列表、引用和分隔线', () => {
  const headings = Array.from({ length: 6 }, (_, i) => '#'.repeat(i + 1) + ' 第' + (i + 1) + '餐');
  const { container } = render(<AssistantText text={[
    ...headings, '', '今天**早餐**', '', '- 鸡蛋', '- 牛奶', '', '2. 散步', '3. 休息',
    '', '---', '', '> **提示**：留意体温',
  ].join('\n')} />);
  expect(screen.getAllByRole('heading', { level: 2 }).map(node => node.textContent))
    .toEqual(['第1餐', '第2餐', '第3餐', '第4餐', '第5餐', '第6餐']);
  expect(screen.getByText('早餐').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem').map(node => node.textContent)).toEqual(['鸡蛋', '牛奶', '散步', '休息']);
  expect(container.querySelector('ol')?.start).toBe(2);
  expect(screen.getByRole('separator')).toBeDefined();
  expect(container.querySelector('blockquote strong')?.textContent).toBe('提示');
});

test('食物表格保留表头和单位，窄屏可聚焦滚动区域', () => {
  render(<AssistantText text={'| 食物 | 数量 |\n| --- | ---: |\n| **牛奶** | 250 ml |'} />);
  const region = screen.getByRole('region', { name: '回复表格' });
  expect(region.tabIndex).toBe(0);
  const table = within(region).getByRole('table');
  expect(within(table).getAllByRole('columnheader').map(node => node.textContent)).toEqual(['食物', '数量']);
  expect(within(table).getAllByRole('cell').map(node => node.textContent)).toEqual(['牛奶', '250 ml']);
  expect(within(table).getByText('牛奶').tagName).toBe('STRONG');
});

test('HTML 只显示为文字，图片只保留说明，链接不会变成可操作元素', () => {
  const { container } = render(<AssistantText text={[
    '<img src="https://example.invalid/photo.png">', '', '![牛奶](https://example.invalid/milk.png)',
    '', '[参考资料](https://example.invalid)', '', '<button>确认</button>',
  ].join('\n')} />);
  expect(container.querySelector('img,a,button')).toBeNull();
  expect(container.textContent).toContain('<button>确认</button>');
  expect(container.textContent).toContain('牛奶');
  expect(container.textContent).toContain('参考资料');
  expect(container.textContent).not.toContain('milk.png');
});

test('换行、健康指标和流式回复里未闭合的格式都可读', () => {
  const { container, rerender } = render(<AssistantText text={'血糖 < 6.1 mmol/L\n体重 -0.5 kg\n**尚未结束'} />);
  expect(container.textContent).toContain('血糖 < 6.1 mmol/L\n体重 -0.5 kg\n**尚未结束');
  rerender(<AssistantText text={'**已结束**'} />);
  expect(screen.getByText('已结束').tagName).toBe('STRONG');
});
