# Ferret Heist: architecture

`index.html` and `style.css` define the page and controls. `src/main.js`
binds browser input, advances the engine with `requestAnimationFrame`, renders
the canvas and translates engine events into sound effects.

`src/game/engine.js` owns the game state and coordinates the ferret, human,
vacuum, loot and stash. `tick` advances only a playing game. An engine state
transition alone does not imply a user-facing control exists. Keep game rules
testable independently of DOM input, canvas drawing and audio.

Game constants live in `src/game/constants.js`. See `tests/` for Vitest
examples and the app README for local preview, build and coverage commands.
