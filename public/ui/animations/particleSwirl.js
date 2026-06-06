/**
 * SNFX Particle Swirl Module (Audio-Reactive)
 * =============================================
 * The particle swirl (SpineFlowParticles in scene.js) is the ONLY
 * animation element that responds to audio/music.
 *
 * It receives audioHigh from the animation loop and uses it to:
 * - Boost particle travel speed along the helix curves
 * - Increase turbulence/drift
 * - Energize visual pulse in the shader
 *
 * The swirl is positioned on top of the DNA helix strands,
 * centered relative to the fox head, starting at ~50% down the spine.
 *
 * Positioning:
 * - Added to fox.group (same parent as spine)
 * - mesh.position.set(0, 0, 0) — inherits spine's Y=-15 offset
 * - Particles start at t=0.5 (halfway down) and flow to t=1.0 (bottom)
 * - On reset, particles return to t=0.5
 *
 * Audio Reactivity:
 * - audioHigh → boosts scroll speed multiplier
 * - scrollVelocity → boosts particle speed and drift
 * - Shader uTime drives color pulse independently
 *
 * Device Adaptation:
 * - Desktop: 1600 particles
 * - Mobile: 600 particles
 * - Reduced-motion: lower speed multiplier, minimal drift
 *
 * IMPORTANT: Only THIS module should be audio-reactive.
 * The helix (DigitalSpine) must remain visual-only.
 */

export const PARTICLE_SWIRL_CONFIG = {
  // Counts
  desktopCount: 1600,
  mobileCount: 600,

  // Positioning
  startT: 0.5,       // particles start at 50% down the spine
  resetT: 0.5,       // on reaching bottom, reset to this position

  // Speed
  baseSpeed: 0.00075,
  audioBoostMultiplier: 5,     // audioHigh * this = speed boost
  scrollBoostMultiplier: 15,   // scrollDelta * this = scroll boost

  // Turbulence
  noiseScale: 0.08,
  baseDrift: 1.2,
  scrollDriftMultiplier: 2,

  // Visual
  baseScale: 0.25,
  scaleRange: 0.6,
  scrollScaleBoost: 3,

  // Shader
  colorPulseSpeed: 2.0,
  breatheSpeed: 1.5,
  breatheAmount: 0.15,
};
