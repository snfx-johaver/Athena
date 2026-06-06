/**
 * SNFX Helix Module (Visual-Only)
 * ================================
 * The DNA double-helix is a purely visual effect.
 * It does NOT react to audio/music under any circumstances.
 *
 * The helix lives in the Three.js scene (scene.js) as the DigitalSpine class.
 * This module documents the separation and provides configuration constants.
 *
 * IMPORTANT: If you are editing this file or DigitalSpine in scene.js,
 * DO NOT add audio reactivity to the helix. Only the particle swirl
 * (SpineFlowParticles) should respond to audio.
 *
 * Configuration:
 * - Position: starts at Y=-15 relative to fox group (below the chin)
 * - Height: 200 units (extends full page depth)
 * - Rotation: gentle constant speed (time * 0.05)
 * - Pulse: shader-driven, time-based only
 * - Colors: purple → cyan → pink gradient
 */

export const HELIX_CONFIG = {
  // Position relative to fox group
  offsetY: -15,

  // Physical dimensions
  height: 200,
  helixRadius: 2.34,
  helixTwists: 6.0,
  strandRadius: 0.35,

  // Animation (visual-only, NO audio)
  rotationSpeed: 0.05,
  pulseSpeed: 4.0,     // shader uTime multiplier for pulse wave
  secondaryPulseSpeed: 1.5,
  microPulseSpeed: 8.0,

  // Colors
  color1: 0x6c63ff,  // purple
  color2: 0x00d4aa,  // cyan/teal
  color3: 0xff6b9d,  // pink

  // Particle flow along helix (also visual-only)
  flowParticleCount: 40,
  flowParticleSpeed: 0.0008,

  // Resolution
  spineSegments: 200,
  tubularSegments: 140,
  radialSegments: 8,
};
