import { useState } from 'react';
import { getHealth } from './api';

export function App() {
  const [health, setHealth] = useState<string>('未连接');

  return (
    <main>
      <h1>Time-Travel KV Store</h1>
      <p>后端状态：{health}</p>
      <button type="button" onClick={() => void getHealth().then((r) => setHealth(r.status))}>
        检查后端
      </button>
    </main>
  );
}
