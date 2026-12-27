import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, type Snapshot } from './api';
import { Icon } from './Icon';
import { StoreDialog, type Panel } from './StoreDialog';
import { KeyList, Timeline } from './Workspace';
import './style.css';

const empty: Snapshot = { version: 0, items: [], changes: [] };

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [panel, setPanel] = useState<Panel>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [blocked, setBlocked] = useState(false);
  // 同一轮事件中的两次提交也必须互斥，不能只等 React 刷新禁用状态。
  const pending = useRef(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    // 提交后要等快照刷新完毕，删除或回滚可能已移除原入口。
    if (panel || busy || !opener.current) return;
    const button = opener.current;
    opener.current = null;
    if (button.isConnected && !button.disabled) button.focus();
    else refreshButton.current?.focus();
  }, [panel, busy]);

  async function run(task: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await task();
    } catch (err) {
      if (err instanceof ApiError && ['NETWORK', 'STORAGE_ERROR'].includes(err.code)) {
        setBlocked(true);
      }
      setError(err instanceof Error ? err.message : '操作失败，请刷新后重试。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function refresh(committed?: string) {
    // 无论刷新结果如何，刷新前的确认都不能再沿用。
    setPanel(undefined);
    try {
      setSnapshot(await api.snapshot());
      setBlocked(false);
    } catch (err) {
      setBlocked(true);
      const reason = err instanceof Error ? err.message : '请检查本地服务。';
      setError((committed ? committed + '，' : '') + '刷新失败，请重新刷新核实。' + reason);
    }
  }

  useEffect(() => {
    let active = true;
    api.snapshot().then(data => {
      if (active) setSnapshot(data);
    }).catch((err: Error) => {
      if (active) {
        setBlocked(true);
        setError(err.message);
      }
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function open(next: Panel, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setError('');
    setNotice('');
    setPanel(next);
  }

  function close() {
    if (!blocked) setError('');
    setPanel(undefined);
  }

  function showEntry(key: string, trigger: HTMLButtonElement) {
    void run(async () => open({ kind: 'edit', entry: await api.read(key) }, trigger));
  }

  function showHistory(key: string, trigger: HTMLButtonElement) {
    void run(async () => open({ kind: 'history', key, entries: (await api.history(key)).entries }, trigger));
  }

  function commit(action: () => Promise<{ version: number }>, context: string) {
    if (blocked || busy || !panel) return;
    void run(async () => {
      let result;
      try {
        result = await action();
      } catch (err) {
        const code = err instanceof ApiError ? err.code : 'NETWORK';
        const reason = err instanceof Error ? err.message : '请求失败';
        if (code === 'INVALID_ARGUMENT') {
          setError(context + '未提交。' + reason);
          return;
        }
        setBlocked(true);
        const detail = code === 'NETWORK' ? '结果不明，请关闭窗口并刷新核实后再操作。'
          : '未完成。' + reason + '。请关闭窗口并刷新后重新确认。';
        setError(context + detail);
        return;
      }
      const message = context + '已完成 · v' + result.version;
      setNotice(message);
      await refresh(message);
    });
  }

  const data = snapshot ?? empty;
  const status = blocked ? '请刷新核实' : snapshot ? '本地服务已连接' : '正在连接';
  return <>
    <header><div className="wrap top">
      <div className="brand"><span><Icon name="layers" size={23} /></span>ChronoKV</div>
      <div className="tools">
        <span className={'status ' + (blocked ? 'offline' : snapshot ? 'live' : '')}>
          <i />{status}
        </span>
        <button ref={refreshButton} className="refresh" disabled={busy} onClick={() => void run(() => refresh())}>
          <Icon name="refresh" />刷新
        </button>
      </div>
    </div></header>
    <main className="wrap">
      <section className="hero">
        <h1>键值存储</h1>
        <div className="stats">
          <div><Icon name="layers" />当前版本<strong>{snapshot ? 'v' + data.version : '—'}</strong></div>
          <div><Icon name="key" />键数量<strong>{snapshot ? data.items.length : '—'}</strong></div>
          <div><Icon name="branch" />变更记录<strong>{snapshot ? data.changes.length : '—'}</strong></div>
        </div>
      </section>
      {error && !panel && <p className="error" role="alert">{error}</p>}
      <div className="columns">
        <KeyList data={data} disabled={busy || blocked} ready={!!snapshot}
          open={open} read={showEntry} history={showHistory} />
        <Timeline data={data} disabled={busy || blocked} history={showHistory}
          rollback={(version, trigger) => open({ kind: 'rollback', version }, trigger)} />
      </div>
    </main>
    {notice && <div className="toast" role="status"><Icon name="check" />{notice}</div>}
    {panel && <StoreDialog panel={panel} data={data} error={error} busy={busy}
      blocked={blocked} close={close} submit={commit} />}
  </>;
}
