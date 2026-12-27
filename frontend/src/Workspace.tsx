import { useState } from 'react';
import { Icon } from './Icon';
import type { Snapshot } from './api';
import type { Panel } from './StoreDialog';

type Common = {
  data: Snapshot;
  disabled: boolean;
  history: (key: string, trigger: HTMLButtonElement) => void;
};

export function displayTime(timestamp: string) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
}

export function StoredValue({ value }: { value: string }) {
  return value === ''
    ? <em className="emptyValue" role="note" aria-label="空字符串" title="长度为 0">空字符串</em>
    : <>{value}</>;
}

export function KeyList({ data, disabled, ready, open, read, history }: Common & {
  ready: boolean;
  open: (panel: Panel, trigger: HTMLButtonElement) => void;
  read: (key: string, trigger: HTMLButtonElement) => void;
}) {
  const [search, setSearch] = useState('');
  const [deleted, setDeleted] = useState(false);
  const items = new Map(data.items.map(entry => [entry.key, entry]));
  const keys = deleted
    ? [...new Set(data.changes.map(change => change.key))].filter(key => !items.has(key))
    : [...items.keys()];
  const rows = keys.filter(key => key.toLowerCase().includes(search.toLowerCase()));
  return <section className="card keys">
    <div className="heading">
      <h2><Icon name="table" size={21} />键值列表</h2>
      <button disabled={disabled} className="primary" onClick={event => open({ kind: 'write' }, event.currentTarget)}>
        <Icon name="plus" />写入键值
      </button>
    </div>
    <div className="filters">
      <label className="search"><Icon name="search" />
        <input type="search" aria-label="搜索键名" placeholder="搜索键名…" value={search}
          onChange={event => setSearch(event.target.value)} />
      </label>
      <div className="tabs">
        <button aria-pressed={!deleted} onClick={() => setDeleted(false)}>当前</button>
        <button aria-pressed={deleted} onClick={() => setDeleted(true)}>已删除</button>
      </div>
    </div>
    <div className="row labels"><span>键名</span><span>值</span><span>版本</span><span>操作</span></div>
    {rows.map(key => {
      const entry = items.get(key);
      return <div className="row item" key={key}>
        <button className="link mono" disabled={disabled} title={key}
          onClick={event => (entry ? read : history)(key, event.currentTarget)}>{key}</button>
        <span className="value">{entry ? <StoredValue value={entry.value} /> : '已删除'}</span>
        <span>{entry ? 'v' + entry.version : '—'}</span>
        <div className="actions">
          <button disabled={disabled} className="link" onClick={event => history(key, event.currentTarget)}>历史</button>
          {entry && <>
            <button aria-label={'编辑 ' + key} title="编辑" disabled={disabled}
              onClick={event => read(key, event.currentTarget)}><Icon name="edit" size={16} /></button>
            <button aria-label={'删除 ' + key} title="删除" className="dangerText" disabled={disabled}
              onClick={event => open({ kind: 'delete', key }, event.currentTarget)}><Icon name="trash" size={16} /></button>
          </>}
        </div>
      </div>;
    })}
    {!rows.length && <div className="empty">
      <img src="/empty.svg" alt="" width="130" height="94" />
      <h3>{!ready ? '暂未加载数据' : search ? '没有匹配的键' : deleted ? '暂无已删除的键' : '暂无键值'}</h3>
      <p>{!ready ? '请检查本地服务连接' : search ? '试试其他键名' : deleted
        ? '删除键后，仍可在这里查看历史' : '点击「写入键值」添加第一条数据'}</p>
    </div>}
  </section>;
}

export function Timeline({ data, disabled, rollback, history }: Common & {
  rollback: (version: number | undefined, trigger: HTMLButtonElement) => void;
}) {
  return <section className="card timeline">
    <div className="heading">
      <h2><Icon name="history" size={21} />版本时间线</h2>
      <button className="outline" disabled={disabled || !data.version}
        onClick={event => rollback(undefined, event.currentTarget)}><Icon name="rollback" size={16} />回滚版本</button>
    </div>
    <ol>
      {data.changes.map(change => <li key={change.version}>
        <div className="event">
          <b>v{change.version}</b>
          {data.version === change.version && <span className="badge">当前</span>}
          <time>{displayTime(change.timestamp)}</time>
        </div>
        <div className="summary">
          <span className={change.operation}>{change.operation === 'put' ? '写入' : '删除'}</span>
          <button className="link mono" disabled={disabled} onClick={event => history(change.key, event.currentTarget)}>
            {change.key}
          </button>
          {data.version !== change.version &&
            <button className="link" disabled={disabled} onClick={event => rollback(change.version, event.currentTarget)}>回滚</button>}
        </div>
      </li>)}
      <li>
        <div className="event"><b>v0</b>{data.version === 0
          ? <span className="badge">当前</span>
          : <button className="link" disabled={disabled} onClick={event => rollback(0, event.currentTarget)}>回滚</button>}</div>
        <div className="summary">初始版本</div>
      </li>
    </ol>
    <div className="hint"><Icon name="info" size={16} />回滚将恢复所有键，并移除之后的变更。</div>
  </section>;
}
