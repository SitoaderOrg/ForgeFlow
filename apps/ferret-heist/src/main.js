import { GameEngine } from './game/engine.js';
import { GameRenderer } from './game/render.js';
import { SoundEffects } from './game/audio.js';
import { GAME_STATES } from './game/constants.js';

window.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('game-canvas');
  const sfx = new SoundEffects();

  const engine = new GameEngine({
    onEvent: (event) => {
      switch (event) {
        case 'pickup':
          sfx.pickup();
          break;
        case 'deposit':
          sfx.deposit();
          break;
        case 'wardance':
          sfx.wardance();
          break;
        case 'bump':
          sfx.bump();
          break;
        case 'stun_vacuum':
          sfx.stunVacuum();
          break;
        case 'caught':
          sfx.caught();
          break;
        case 'victory':
          sfx.victory();
          break;
        default:
          break;
      }
    }
  });

  const renderer = new GameRenderer(canvas);
  const keys = {};
  const statusEl = document.getElementById('game-status');
  const pauseBtnEl = document.getElementById('btn-pause');

  const announce = (text) => {
    if (statusEl) statusEl.textContent = text;
  };

  const syncPauseState = () => {
    const paused = engine.state === GAME_STATES.PAUSED;
    if (pauseBtnEl) pauseBtnEl.setAttribute('aria-pressed', String(paused));
  };

  const announcePauseState = (state) => {
    if (state === GAME_STATES.PAUSED) {
      announce('Paused. Press P or activate the Pause button to resume.');
    } else {
      announce('Resumed.');
    }
    syncPauseState();
  };

  // Keyboard handlers
  window.addEventListener('keydown', (e) => {
    if (
      e.key &&
      e.key.toLowerCase() === 'p' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      if (e.repeat) return;
      if (
        engine.state === GAME_STATES.PLAYING ||
        engine.state === GAME_STATES.PAUSED
      ) {
        engine.pause();
        announcePauseState(engine.state);
        return;
      }
    }

    keys[e.code] = true;

    if (engine.state === GAME_STATES.MENU) {
      engine.start();
    } else if (
      engine.state === GAME_STATES.LEVEL_CLEARED ||
      engine.state === GAME_STATES.CAUGHT
    ) {
      engine.restart();
    }
  });

  window.addEventListener('keyup', (e) => {
    keys[e.code] = false;
  });

  // Canvas click to start/restart
  canvas.addEventListener('click', () => {
    sfx.init();
    if (engine.state === GAME_STATES.MENU) {
      engine.start();
    } else if (
      engine.state === GAME_STATES.LEVEL_CLEARED ||
      engine.state === GAME_STATES.CAUGHT
    ) {
      engine.restart();
    }
  });

  // On-screen control buttons for touch or mouse testing
  const bindButton = (id, keyCode) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const startPress = (e) => {
      e.preventDefault();
      keys[keyCode] = true;
      if (engine.state === GAME_STATES.MENU) engine.start();
    };
    const endPress = (e) => {
      e.preventDefault();
      keys[keyCode] = false;
    };
    btn.addEventListener('mousedown', startPress);
    btn.addEventListener('mouseup', endPress);
    btn.addEventListener('mouseleave', endPress);
    btn.addEventListener('touchstart', startPress, { passive: false });
    btn.addEventListener('touchend', endPress, { passive: false });
  };

  bindButton('btn-up', 'ArrowUp');
  bindButton('btn-down', 'ArrowDown');
  bindButton('btn-left', 'ArrowLeft');
  bindButton('btn-right', 'ArrowRight');
  bindButton('btn-dance', 'Space');

  if (pauseBtnEl) {
    pauseBtnEl.addEventListener('keydown', (e) => {
      if (e.code === 'Space' || e.code === 'Enter') {
        e.stopPropagation();
        if (e.code === 'Enter' && e.repeat) e.preventDefault();
      }
    });
    pauseBtnEl.addEventListener('mousedown', (e) => {
      if (e.button === 0) e.preventDefault();
    });
    pauseBtnEl.addEventListener('click', () => {
      engine.pause();
      announcePauseState(engine.state);
    });
  }

  const restartBtn = document.getElementById('btn-restart');
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      sfx.init();
      engine.restart();
      syncPauseState();
    });
  }

  // Main game loop
  let lastTime = performance.now();
  function gameLoop(now) {
    const dt = Math.min((now - lastTime) / 16.666, 2.0);
    lastTime = now;

    engine.tick(keys, dt);
    renderer.render(engine);

    requestAnimationFrame(gameLoop);
  }

  requestAnimationFrame(gameLoop);
});
