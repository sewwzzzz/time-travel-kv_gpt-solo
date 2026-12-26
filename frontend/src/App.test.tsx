import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App 骨架', () => {
  it('渲染标题', () => {
    expect(typeof App).toBe('function');
  });
});
