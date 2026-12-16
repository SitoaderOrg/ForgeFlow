import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GAME_STATES } from '../src/game/constants.js';
import { GameRenderer } from '../src/game/render.js';

describe('pause controls', () => {
  let windowTarget;
  let buttons;
  let frame;
  let engine;

  const key = (type, code, repeat = false) => {
    const event = new Event(type);
    Object.assign(event, { code, repeat });
    windowTarget.dispatchEvent(event);
  };

  beforeEach(async () => {
    vi.resetModules();
    windowTarget = new EventTarget();
    buttons = Object.fromEntries(
      [
        'game-canvas',
        'btn-up',
        'btn-down',
        'btn-left',
        'btn-right',
        'btn-dance',
        'btn-pause',
        'btn-restart'
      ].map((id) => [id, new EventTarget()])
    );
    vi.stubGlobal('window', windowTarget);
    vi.stubGlobal('document', { getElementById: (id) => buttons[id] });
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      frame = callback;
    });
    vi.doMock('../src/game/render.js', () => ({
      GameRenderer: class {
        render(value) {
          engine = value;
        }
      }
    }));
    vi.doMock('../src/game/audio.js', () => ({
      SoundEffects: class {
        init() {}
      }
    }));
    await import('../src/main.js');
    windowTarget.dispatchEvent(new Event('DOMContentLoaded'));
    frame(performance.now());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock('../src/game/render.js');
    vi.doUnmock('../src/game/audio.js');
  });

  it('pauses and resumes with P without advancing the run or repeating', () => {
    key('keydown', 'Enter');
    engine.setMessage('Frozen message', 20);
    const before = JSON.stringify({
      ferret: engine.ferret,
      human: engine.human,
      vacuum: engine.vacuum,
      message: engine.message,
      timer: engine.messageTimer
    });

    key('keydown', 'KeyP');
    key('keydown', 'KeyP', true);
    key('keydown', 'ArrowRight');
    buttons['btn-up'].dispatchEvent(
      new Event('mousedown', { cancelable: true })
    );
    frame(performance.now() + 100);
    expect(engine.state).toBe(GAME_STATES.PAUSED);
    expect(
      JSON.stringify({
        ferret: engine.ferret,
        human: engine.human,
        vacuum: engine.vacuum,
        message: engine.message,
        timer: engine.messageTimer
      })
    ).toBe(before);

    key('keyup', 'ArrowRight');
    buttons['btn-up'].dispatchEvent(new Event('mouseup', { cancelable: true }));
    key('keydown', 'KeyP');
    expect(engine.state).toBe(GAME_STATES.PLAYING);
    expect(engine.messageTimer).toBe(20);
    frame(performance.now() + 200);
    expect(engine.messageTimer).toBeLessThan(20);
  });

  it('toggles with the Pause button without restarting', () => {
    key('keydown', 'Enter');
    const ferret = engine.ferret;
    buttons['btn-pause'].dispatchEvent(new Event('click'));
    expect(engine.state).toBe(GAME_STATES.PAUSED);
    buttons['btn-pause'].dispatchEvent(new Event('click'));
    expect(engine.state).toBe(GAME_STATES.PLAYING);
    expect(engine.ferret).toBe(ferret);
  });

  it.each([GAME_STATES.MENU, GAME_STATES.LEVEL_CLEARED, GAME_STATES.CAUGHT])(
    'does not pause on %s',
    (state) => {
      engine.state = state;
      buttons['btn-pause'].dispatchEvent(new Event('click'));
      expect(engine.state).toBe(state);
      key('keydown', 'KeyP');
      expect(engine.state).not.toBe(GAME_STATES.PAUSED);
    }
  );
});

it('draws the pause overlay and resume instructions', () => {
  const ctx = { fillRect: vi.fn(), fillText: vi.fn() };
  const renderer = new GameRenderer({ getContext: () => ctx });
  renderer.drawOverlays(ctx, { state: GAME_STATES.PAUSED });
  expect(ctx.fillText).toHaveBeenCalledWith(
    'Paused',
    expect.any(Number),
    expect.any(Number)
  );
  expect(ctx.fillText).toHaveBeenCalledWith(
    'Press P or the Pause button to resume',
    expect.any(Number),
    expect.any(Number)
  );
});
