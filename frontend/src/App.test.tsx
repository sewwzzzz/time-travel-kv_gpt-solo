// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Entry, type Snapshot } from './api';
import { KeyList, Timeline } from './Workspace';
import { StoreDialog } from './StoreDialog';

const first: Entry = {
  version: 1, key: 'a /?中文&', operation: 'put', value: '<text>',
  timestamp: '2026-12-27T00:00:00Z',
};
const removed: Entry = { ...first, version: 2, operation: 'delete' };
const data: Snapshot = { version: 2, items: [], changes: [removed, first] };
const noop = () => undefined;

afterEach(() => vi.unstubAllGlobals());

describe('本地键值工作台', () => {
  it('REQ-0006-01 展示最新值，按文本显示标记', () => {
    const view = renderToStaticMarkup(<KeyList data={{ ...data, items: [first] }}
      disabled={false} ready open={noop} read={noop} history={noop} />);
    expect(view).toContain('&lt;text&gt;');
    expect(view).toContain('写入键值');
    expect(view).toContain('搜索键名');
  });

  it('REQ-0006-01 REQ-0006-02 特殊键和空字符串原样传输', async () => {
    const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json(first));
    vi.stubGlobal('fetch', send);
    await api.write(first.key, '');
    await api.read(first.key);
    await api.remove(first.key);
    expect(send.mock.calls[0][1].body).toBe(JSON.stringify({ key: first.key, value: '' }));
    for (const [path] of send.mock.calls.slice(1)) {
      expect(new URL(path, 'http://localhost').searchParams.get('key')).toBe(first.key);
    }
    expect(send.mock.calls[2][1].method).toBe('DELETE');
  });

  it('REQ-0006-03 按先后顺序显示写入与删除前的值', () => {
    const view = renderToStaticMarkup(<StoreDialog data={data} error="" busy={false}
      panel={{ kind: 'history', key: first.key, entries: [first, removed] }}
      close={noop} submit={noop} />);
    expect(view.indexOf('v1')).toBeLessThan(view.indexOf('v2'));
    expect(view).toContain('删除前的值');
    expect(view.match(/&lt;text&gt;/g)).toHaveLength(2);
  });

  it('REQ-0006-04 回到初始版本须显示丢失范围并确认', () => {
    const view = renderToStaticMarkup(<StoreDialog data={data} error="" busy={false}
      panel={{ kind: 'rollback', version: 0 }} close={noop} submit={noop} />);
    expect(view).toContain('永久移除之后的 2 条变更');
    expect(view).toContain('确认回滚');
  });

  it('REQ-0006-05 时间线不补不存在的版本', () => {
    const branch = { ...first, version: 3 };
    const view = renderToStaticMarkup(<Timeline disabled={false} history={noop} rollback={noop}
      data={{ version: 3, items: [branch], changes: [branch, first] }} />);
    expect(view).toContain('v3');
    expect(view).not.toContain('>v2<');
    expect(view).toContain('v0');
  });

  it('REQ-0006-06 回滚携带当前版本，保留接口错误，不自动重试', async () => {
    const send = vi.fn(async (_path: string, _options: RequestInit) =>
      Response.json({ error: { code: 'VERSION_CONFLICT', message: '请刷新' } }, { status: 409 }));
    vi.stubGlobal('fetch', send);
    await expect(api.rollback(0, 2)).rejects.toMatchObject({ code: 'VERSION_CONFLICT', message: '请刷新' });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1].body).toBe('{"version":0,"expected_version":2}');
  });
});

const items = ['  first\nsecond  ', '', '空字符串', ' \t '].map((value, index) => ({
  ...first, version: index + 1, key: ['Alpha', 'Bravo', 'Charlie', 'Delta'][index], value,
}));
const initial = { items, changes: [...items].reverse(), version: 4 };
type Action = 'write' | 'delete' | 'rollback';
const actions: Action[] = ['write', 'delete', 'rollback'];
const confirmButton = 'footer button:last-child';
const refreshButton = '.refresh';
const newButton = '.keys .primary';
const closeButton = 'dialog [aria-label="关闭"]';

function button(selector: string) {
  const node = document.querySelector<HTMLButtonElement>(selector);
  if (!node) throw new Error('找不到按钮 ' + selector);
  return node;
}

async function click(selector: string) {
  await act(async () => button(selector).click());
}

async function change(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)!;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}

async function openAction(action: Action) {
  if (action === 'delete') return click('[aria-label="删除 Alpha"]');
  if (action === 'rollback') {
    await click('.timeline .outline');
    await change('dialog select', '0');
    return;
  }
  await click(newButton);
  await change('dialog input', 'Alpha');
  await change('dialog textarea', 'new');
}

function problem(status: 422 | 409 | 503) {
  const code = { 422: 'INVALID_ARGUMENT', 409: 'VERSION_CONFLICT', 503: 'STORAGE_ERROR' }[status];
  return Response.json({ error: { code, message: '请求失败' } }, { status });
}

async function tryOldConfirmation(form: HTMLFormElement) {
  await act(async () => {
    form.querySelector<HTMLButtonElement>(confirmButton)?.click();
    // 绕过按钮本身，验证表单提交处理也有保护。
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('REQ-0006-01/02/04/06 受控交互', () => {
  const send = vi.fn<(path: string, options: RequestInit) => Promise<Response>>();
  const mutations = () => send.mock.calls.filter(([, options]) => options.method !== 'GET');
  const alert = () => document.querySelector('[role=alert]')?.textContent;
  let root: ReturnType<typeof createRoot>;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', send);
    send.mockReset().mockImplementation(async () => Response.json(initial));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<App />));
    expect(button(newButton).disabled).toBe(false);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  describe('REQ-0006-01/02/03/04 弹窗焦点', () => {
    beforeEach(() => {
      // happy-dom 只设置 open，补上浏览器打开原生模态框时的默认聚焦。
      const showModal = HTMLDialogElement.prototype.showModal;
      vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
        showModal.call(this);
        this.querySelector<HTMLElement>('[autofocus], button')?.focus();
      });
    });

    afterEach(() => vi.restoreAllMocks());

    async function escape() {
      await act(async () => {
        document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
      });
      expect(document.querySelector('dialog')).toBeNull();
    }

    it.each([
      [newButton, 'dialog input'],
      ['[aria-label="编辑 Alpha"]', 'dialog textarea'],
      ['.item button.mono', 'dialog textarea'],
    ])('打开 %s 后可直接输入', async (selector, field) => {
      if (selector !== newButton) send.mockResolvedValueOnce(Response.json(items[0]));
      button(selector).focus();
      await click(selector);
      expect(document.activeElement?.matches(field)).toBe(true);
    });

    it.each([newButton, '[aria-label="删除 Alpha"]', '.timeline .outline', '.timeline li:last-child button'])(
      'Esc 后回到原按钮 %s', async selector => {
        const opener = button(selector);
        opener.focus();
        await click(selector);
        await escape();
        expect(document.activeElement === opener).toBe(true);
        expect(mutations()).toHaveLength(0);
      });

    it.each(['[aria-label="编辑 Alpha"]', '.item .actions button', '.timeline .summary button'])(
      '异步读取暂时禁用 %s，Esc 仍返回原入口', async selector => {
        const opener = button(selector);
        opener.focus();
        let finish!: () => void;
        send.mockImplementationOnce(() => new Promise<Response>(resolve => {
          finish = () => resolve(Response.json(selector.includes('编辑') ? items[0] : { entries: items }));
        }));
        await click(selector);
        expect(opener.disabled).toBe(true);
        opener.blur();
        await act(async () => finish());
        await escape();
        expect(document.activeElement === opener).toBe(true);
      });

    it.each([closeButton, 'footer .outline'])('使用 %s 关闭也恢复焦点', async selector => {
      const opener = button(newButton);
      opener.focus();
      await click(newButton);
      await click(selector);
      expect(document.activeElement === opener).toBe(true);
    });

    it('冲突使入口失效后，Esc 返回刷新按钮', async () => {
      button('.timeline .outline').focus();
      await openAction('rollback');
      send.mockResolvedValueOnce(problem(409));
      await click(confirmButton);
      await escape();
      expect(button('.timeline .outline').disabled).toBe(true);
      expect(document.activeElement === button(refreshButton)).toBe(true);
    });
  });

  describe.each(actions)('%s', action => {
    it.each(['lost', 422, 503] as const)('H1 在途锁定原对象并保留错误上下文 %s', async mode => {
      await openAction(action);
      let finish!: () => void;
      send.mockImplementationOnce(() => new Promise<Response>((resolve, reject) => {
        finish = () => mode === 'lost' ? reject(new Error('lost')) : resolve(problem(mode));
      }));
      await click(confirmButton);
      expect(mutations()).toHaveLength(1);
      expect(button(confirmButton).disabled).toBe(true);
      expect(button(refreshButton).disabled).toBe(true);
      await click('[aria-label="删除 Bravo"]');
      if (action === 'write') {
        expect.soft(document.querySelector<HTMLInputElement>('dialog input')!.disabled).toBe(true);
        expect.soft(document.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
        await change('dialog input', 'Bravo');
        await change('textarea', 'other');
      } else if (action === 'rollback') {
        expect.soft(document.querySelector<HTMLSelectElement>('select')!.disabled).toBe(true);
        await change('select', '2');
      }
      await act(async () => finish());
      expect(mutations()).toHaveLength(1);
      const [path, options] = mutations()[0];
      if (action === 'write') {
        expect(JSON.parse(String(options.body))).toEqual({ key: 'Alpha', value: 'new' });
        expect.soft(document.querySelector<HTMLInputElement>('dialog input')?.value).toBe('Alpha');
        expect.soft(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('new');
      } else if (action === 'rollback') {
        expect(JSON.parse(String(options.body))).toEqual({ version: 0, expected_version: 4 });
        expect.soft(document.querySelector<HTMLSelectElement>('select')?.value).toBe('0');
      } else {
        expect(path).toBe('/api/keys?key=Alpha');
      }
      expect(alert()).toContain({ write: '写入', delete: '删除', rollback: '回滚' }[action]);
      expect(alert()).toContain(action === 'rollback' ? 'v0' : 'Alpha');
      expect(button(confirmButton).disabled).toBe(mode !== 422);
      if (mode !== 422) {
        await tryOldConfirmation(document.querySelector('form')!);
        expect(mutations()).toHaveLength(1);
      }
    });

    it('H2 已提交但刷新 503 不误报提交失败，也不重放', async () => {
      await openAction(action);
      send.mockResolvedValueOnce(Response.json({ version: action === 'rollback' ? 0 : 5 }))
        .mockResolvedValueOnce(problem(503));
      await click(confirmButton);
      expect(document.querySelector('dialog')).toBeNull();
      expect(button(newButton).disabled).toBe(true);
      expect(alert()).toMatch(/已.*刷新/);
      expect(mutations()).toHaveLength(1);
      await click(refreshButton);
      expect(button(newButton).disabled).toBe(false);
      expect(mutations()).toHaveLength(1);
    });
  });

  it('B6 写入已落盘但响应丢失，核实前拒绝重提', async () => {
    const committed: Entry[] = [];
    send.mockImplementation(async (_path, options) => {
      if (options.method === 'POST') {
        committed.push({ ...items[0], ...JSON.parse(String(options.body)), version: 5 + committed.length });
        throw new Error('lost after commit');
      }
      return Response.json({ version: 5, items: committed, changes: [...committed, ...initial.changes] });
    });
    await openAction('write');
    const form = document.querySelector('form')!;
    await click(confirmButton);
    await tryOldConfirmation(form);
    expect(committed).toHaveLength(1);
    expect(alert()).toMatch(/结果.*(不明|未知|确认|核实)/);
    await click(closeButton);
    expect(button(newButton).disabled).toBe(true);
    await click(newButton);
    expect(document.querySelector('dialog')).toBeNull();
    send.mockResolvedValueOnce(problem(503));
    await click(refreshButton);
    expect(button(newButton).disabled).toBe(true);
    await click(refreshButton);
    expect(document.querySelector('.item .value')?.textContent).toBe('new');
    expect(committed).toHaveLength(1);
    await openAction('write');
    expect(button(confirmButton).disabled).toBe(false);
    await change('dialog textarea', 'verified');
    send.mockResolvedValueOnce(Response.json({ version: 6 }));
    await click(confirmButton);
    expect(mutations()).toHaveLength(2);
    expect(JSON.parse(String(mutations()[1][1].body)).value).toBe('verified');
  });

  it('B7 409 后旧回滚失效，刷新重选才发送新头版本', async () => {
    await openAction('rollback');
    const form = document.querySelector('form')!;
    let conflict!: (response: Response) => void;
    send.mockImplementationOnce(() => new Promise<Response>(resolve => { conflict = resolve; }));
    await click(confirmButton);
    await change('select', '2');
    await act(async () => conflict(problem(409)));
    expect(document.querySelector<HTMLSelectElement>('select')?.value).toBe('0');
    expect(button(confirmButton).disabled).toBe(true);
    await tryOldConfirmation(form);
    expect(mutations()).toHaveLength(1);
    expect(alert()).toMatch(/v0.*刷新/);
    await click(closeButton);
    expect(button('.timeline .outline').disabled).toBe(true);
    const head = { ...items[0], version: 5 };
    send.mockResolvedValueOnce(Response.json({ ...initial, version: 5, changes: [head, ...initial.changes] }));
    await click(refreshButton);
    await tryOldConfirmation(form);
    expect(mutations()).toHaveLength(1);
    await openAction('rollback');
    send.mockResolvedValueOnce(Response.json({ version: 0 }));
    await click(confirmButton);
    expect(mutations().map(([, opt]) => JSON.parse(String(opt.body)))).toEqual([
      { version: 0, expected_version: 4 }, { version: 0, expected_version: 5 },
    ]);
  });

  it.each(['delete', 'rollback'] as const)('H2 %s 刷新 503 使旧确认永久失效', async action => {
    await openAction(action);
    const form = document.querySelector('form')!;
    send.mockResolvedValueOnce(problem(503));
    await click(refreshButton);
    await tryOldConfirmation(form);
    expect(mutations()).toHaveLength(0);
    expect(send.mock.calls.map(([path]) => path)).toEqual(['/api/store', '/api/store']);
    expect(button(newButton).disabled).toBe(true);
    await click(refreshButton);
    await tryOldConfirmation(form);
    expect(mutations()).toHaveLength(0);
    expect(document.querySelector('dialog')).toBeNull();
    await openAction(action);
    expect(button(confirmButton).disabled).toBe(false);
  });

  it('M2 列表和历史可区分空串、同名字面量、空白与多行文本', async () => {
    function check(selector: string) {
      const nodes = Array.from(document.querySelectorAll(selector));
      expect(nodes.map(node => node.textContent)).toEqual(['  first\nsecond  ', '空字符串', '空字符串', ' \t ']);
      expect(nodes[1].querySelector('[aria-label="空字符串"]')).not.toBeNull();
      expect(nodes[2].querySelector('[aria-label]')).toBeNull();
      expect(nodes[1].innerHTML).not.toBe(nodes[2].innerHTML);
    }
    check('.item .value');
    send.mockResolvedValueOnce(Response.json({ entries: items.map(item => ({ ...item, key: 'Alpha' })) }));
    await click('.item .actions button');
    check('.record pre');
  });
});
