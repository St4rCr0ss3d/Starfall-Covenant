// Values that must agree on both sides of the network boundary. Keeping these
// in a browser-loadable module makes the wire format and HUD honest by design,
// rather than by source-text tests comparing duplicate numbers.
export const WORLD_W = 1280;
export const WORLD_H = 800;
export const PLAYER_BAND_TOP = 34;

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
});
