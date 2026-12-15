import { describe, it, expect, vi } from 'vitest';
import { GameEngine } from '../src/game/engine.js';
import { GameRenderer } from '../src/game/render.js';

describe('available loot rendering', () => {
  it('shows starting items and follows pickup, drop and deposit state', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      strokeText: vi.fn(),
      fillText: vi.fn()
    };
    const renderer = new GameRenderer({ getContext: () => ctx });
    const engine = new GameEngine();
    const item = engine.lootList[0];

    renderer.drawLoot(ctx, engine.lootList);
    expect(ctx.fillText.mock.calls.map(([text]) => text)).toEqual([
      '🧦',
      'SOCK',
      '👟',
      'SLIPPER',
      '🔑',
      'KEYS',
      '📱',
      'REMOTE',
      '🧦',
      'SOCK',
      '💍',
      'RING'
    ]);

    engine.ferret.pickUp(item);
    ctx.fillText.mockClear();
    renderer.drawLoot(ctx, [item]);
    expect(ctx.fillText).not.toHaveBeenCalled();

    engine.ferret.x = 350;
    engine.ferret.y = 300;
    engine.ferret.dropItem();
    renderer.drawLoot(ctx, [item]);
    expect(ctx.fillText).toHaveBeenCalledWith(item.emoji, 350, 300);
    expect(ctx.fillText).toHaveBeenCalledWith('SOCK', 350, 339);

    engine.stash.deposit(item);
    ctx.fillText.mockClear();
    renderer.drawLoot(ctx, [item]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});
