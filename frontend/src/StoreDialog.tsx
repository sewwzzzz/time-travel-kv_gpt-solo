import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Entry, type Snapshot } from './api';
import { Icon } from './Icon';
import { displayTime, StoredValue } from './Workspace';

export type Panel =
  | { kind: 'write' }
  | { kind: 'edit'; entry: Entry }
  | { kind: 'history'; key: string; entries: Entry[] }
  | { kind: 'delete'; key: string }
  | { kind: 'rollback'; version?: number };

interface Props {
  panel: Panel;
  data: Snapshot;
  error: string;
  busy: boolean;
  blocked?: boolean;
  close: () => void;
  submit: (action: () => Promise<{ version: number }>, context: string) => void;
}

const titles = {
  write: '写入键值', edit: '查看与编辑', history: '变更历史', delete: '删除键', rollback: '回滚版本',
};

export function StoreDialog({ panel, data, error, busy, blocked = false, close, submit }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState(panel.kind === 'edit' ? panel.entry.key : '');
  const [value, setValue] = useState(panel.kind === 'edit' ? panel.entry.value : '');
  const [target, setTarget] = useState(panel.kind === 'rollback' ? panel.version?.toString() ?? '' : '');
  const [warning, setWarning] = useState('');
  const locked = busy || blocked;
  const danger = panel.kind === 'delete' || panel.kind === 'rollback';
  const count = data.changes.filter(change => change.version > Number(target)).length;
  const keyField = useRef<HTMLInputElement>(null);
  const valueField = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // 原生模态框打开时会先执行自己的聚焦步骤。
    if (panel.kind === 'write') keyField.current?.focus();
    if (panel.kind === 'edit') valueField.current?.focus();
    return () => dialog.close();
  }, [panel.kind]);

  function confirm(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    setWarning('');
    switch (panel.kind) {
      case 'write':
      case 'edit':
        if (!key.trim()) return setWarning('请输入非空的键名');
        submit(() => api.write(key, value), '写入「' + key + '」');
        break;
      case 'delete':
        submit(() => api.remove(panel.key), '删除「' + panel.key + '」');
        break;
      case 'rollback':
        if (target === '') return setWarning('请选择目标版本');
        submit(() => api.rollback(Number(target), data.version), '回滚到 v' + target + ' ');
        break;
    }
  }

  return <dialog ref={ref} aria-labelledby="panel-title" onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <form onSubmit={confirm}>
      <div className="heading">
        <h2 id="panel-title">{titles[panel.kind]}</h2>
        <button type="button" disabled={busy} onClick={close} aria-label="关闭"><Icon name="close" /></button>
      </div>
      {(panel.kind === 'edit' || panel.kind === 'write') && <>
        <label>键名<input disabled={locked} ref={keyField} value={key} readOnly={panel.kind === 'edit'}
          placeholder="例如 theme" onChange={event => !locked && setKey(event.target.value)} /></label>
        {panel.kind === 'write' && data.items.some(entry => entry.key === key)
          && <p>该键已存在，写入将覆盖当前值。</p>}
        <label>值<textarea disabled={locked} ref={valueField} value={value}
          placeholder="输入字符串，留空将写入空字符串" rows={5}
          onChange={event => !locked && setValue(event.target.value)} /></label>
      </>}
      {panel.kind === 'history' && <>
        <h3 className="mono">{panel.key}</h3>
        {!panel.entries.length && <p>该键暂无历史，请刷新列表。</p>}
        {panel.entries.map(entry => <div className="record" key={entry.version}>
          <div className="event"><b>v{entry.version}</b>
            <span className={entry.operation}>{entry.operation === 'put' ? '写入' : '删除 · 删除前的值'}</span>
            <time>{displayTime(entry.timestamp)}</time>
          </div>
          <pre><StoredValue value={entry.value} /></pre>
        </div>)}
      </>}
      {panel.kind === 'delete' && <>
        <p>确认删除以下键？删除后仍可查看变更历史。</p>
        <pre>{panel.key}</pre>
      </>}
      {panel.kind === 'rollback' && <>
        <label>目标版本<select disabled={locked} value={target} onChange={event => !locked && setTarget(event.target.value)}>
          <option value="">选择要恢复的历史版本</option>
          {data.changes.slice(1).map(change => <option key={change.version} value={change.version}>
            v{change.version} · {displayTime(change.timestamp)}
          </option>)}
          <option value="0">v0 · 初始版本（空库）</option>
        </select></label>
        <p className="caution">{target !== ''
          ? '所有键将从 v' + data.version + ' 恢复到 v' + target + '，永久移除之后的 ' + count + ' 条变更。'
          : '回滚将影响整个存储，目标版本之后的变更会被永久移除。'}此操作无法撤销。</p>
      </>}
      {(warning || error) && <p role="alert" className="error">{warning || error}</p>}
      {panel.kind !== 'history' && <footer>
        <button className="outline" type="button" disabled={busy} onClick={close}>取消</button>
        <button className={danger ? 'danger' : 'primary'} disabled={locked || (panel.kind === 'rollback' && !target)}>
          {busy ? '处理中…' : panel.kind === 'delete' ? '确认删除' : panel.kind === 'rollback'
            ? '确认回滚' : panel.kind === 'edit' ? '保存更改' : '写入'}
        </button>
      </footer>}
    </form>
  </dialog>;
}
