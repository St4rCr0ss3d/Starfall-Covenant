// Values that must agree on both sides of the network boundary. Keeping these
// in a browser-loadable module makes the wire format and HUD honest by design,
// rather than by source-text tests comparing duplicate numbers.
export const WORLD_W = 1280;
export const WORLD_H = 800;
export const PLAYER_BAND_TOP = 34;

// A race room hosts two independent crews. Other modes share one battlefield.
export const MAX_PLAYERS = 4;
export const RACE_TEAM_SIZE = 3;
export const roomCapacity = mode => mode === 'race' ? 2 * RACE_TEAM_SIZE : MAX_PLAYERS;
export const PLAYER_COLORS = Object.freeze([
  '#3df5ff', '#ff4dd8', '#8cff4d', '#ffb020', '#b093ff', '#ff7669',
]);

// The Last Light's composite sockets cross the simulation/render boundary:
// these are collision circles on the server and visible modules in Canvas.
export const LAST_LIGHT_CORE_R = 30;
export const LAST_LIGHT_PARTS = Object.freeze([
  Object.freeze({ id: 'lens', x: 0, y: -27, r: 10 }),
  Object.freeze({ id: 'turretL', x: -29, y: -32, r: 20 }),
  Object.freeze({ id: 'turretR', x: 29, y: -32, r: 20 }),
  Object.freeze({ id: 'wingL', x: -43, y: 24, r: 20 }),
  Object.freeze({ id: 'wingR', x: 43, y: 24, r: 20 }),
  Object.freeze({ id: 'mantle', x: 0, y: 8, r: 24 }),
  Object.freeze({ id: 'engineL', x: -12, y: 37, r: 12 }),
  Object.freeze({ id: 'engineR', x: 12, y: 37, r: 12 }),
  Object.freeze({ id: 'beacon', x: 0, y: 10, r: 14 }),
]);

export const ENEMY_FLAGS = Object.freeze({
  FLASH: 1, BOSS: 2, CLOAK: 4, DIVE: 8, SHIELD: 16,
  BUFF: 32, CAPTIVE: 64, STUN: 128, SLOW: 256, BURN: 512,
  BOUNTY: 1024, MARKED: 2048,
});

export const HUD_MECHANICS = Object.freeze({
  moxieMin: 0,
  moxieMax: 0.80,
  railStep: 0.20,
  railMax: 1.00,
  arcPanels: 3,
  arcSpread: Math.PI * 0.86,
  arcFacing: -Math.PI / 2,
  arcRMin: 54,
  arcRMax: 116,
  choirGolem: 0.30,
  choirRevive: 0.48,
  choirTotem: 0.20,
  totemRadius: 105,
  totemPulse: 4,
  totemHp: 2,
  choirStill: 1.5,
  choirRequiem: 2.5,
  choirChannelSlow: 0.34,
  choirGolems: 3,
  squadStepX: 17,
  squadStepY: 13,
  squadShipW: 14,
  railSpan: WORLD_H * 0.82,
  shrineRadius: 300,
  snareRadius: 210,
  sawOrbit: 68,
  sawRadius: 11,
  lastLightBeaconRadius: 260,
  snapHold: 1.5,
  snapCharges: 3,
  snapSlow: 0.4,
});

// How a pilot steers, whatever is in their hands. The server flies the ship
// with these and the client predicts with them, so the two cannot disagree.
export const STEER = Object.freeze({
  gain: 5,      // px/s asked for per px of distance, so a ship eases onto a cursor
  dead: 6,      // close enough: hold station, which is what lets a shield mend
});

/**
 * Turn an input packet into a heading of length 0..1. Keys win, then a stick
 * (`sx`,`sy`), then a point to fly to (`tx`,`ty`).
 */
export function steerVector(inp, x, y, speed) {
  const kx = (inp.r ? 1 : 0) - (inp.l ? 1 : 0), ky = (inp.d ? 1 : 0) - (inp.u ? 1 : 0);
  if (kx || ky) { const n = Math.hypot(kx, ky); return [kx / n, ky / n]; }
  if (inp.sx || inp.sy) {
    const n = Math.max(1, Math.hypot(inp.sx || 0, inp.sy || 0));
    return [(inp.sx || 0) / n, (inp.sy || 0) / n];
  }
  if (inp.tx == null) return [0, 0];
  const dx = inp.tx - x, dy = inp.ty - y, d = Math.hypot(dx, dy);
  if (d <= STEER.dead) return [0, 0];
  const m = Math.min(1, d * STEER.gain / (speed || 1)) / d;
  return [dx * m, dy * m];
}

/** Which way a cursor pilot dashes: where they steer, else the way they drift. */
export function dashHeading(ax, ay, vx, vy) {
  const [x, y] = ax || ay ? [ax, ay] : Math.hypot(vx, vy) > 40 ? [vx, vy] : [0, 0];
  const n = Math.hypot(x, y);
  return n ? [x / n, y / n] : [0, 0];
}
