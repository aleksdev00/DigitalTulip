/**
 * Digital Tulip - shared animation timeline.
 *
 * Pure, closed form state machine (no rendering, no DOM) so the same behaviour
 * is reproduced by the Android implementation. All durations and the message
 * text come from shared/configuration/experience.json.
 *
 * States: intro (darkness -> awakening -> formation -> complete) and the
 * repeatable interaction cycle (burst -> scattered -> reform -> complete).
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export class Experience {
  constructor(config) {
    this.config = config;
    this.reset();
  }

  reset() {
    this.mode = 'intro';      // 'intro' | 'burst'
    this.clock = 0;           // seconds inside the current mode
    this.form = 0;
    this.reveal = 0;
    this.burst = 0;
    this.messageAlpha = 0;
    this.glow = 0;
    this.clickCount = 0;
    this.state = { reveal: 0, form: 0, burst: 0, messageAlpha: 0, glow: 0 };
    this.apply();
  }

  /** Full assembly progress 0..1 (used to gate clicks). */
  get assembled() {
    return this.form > 0.985;
  }

  /** A click / tap anywhere on the screen. */
  trigger() {
    if (this.mode === 'burst') {
      // a second tap during a dispersal restarts it from the scattered state
      this.clock = Math.max(this.clock, this.config.interaction.collapseSeconds);
      return false;
    }
    if (this.form < 0.15) return false; // ignore taps before anything has formed
    this.mode = 'burst';
    this.clock = 0;
    this.clickCount++;
    this.apply();
    return true;
  }

  update(dt) {
    this.clock += Math.max(0, dt);
    this.apply();
  }

  /** Jump to an absolute time. Used by the deterministic screenshot tool. */
  seek(t) {
    this.mode = 'intro';
    this.clock = Math.max(0, t);
    this.apply();
  }

  apply() {
    const s = this.mode === 'intro' ? this.introState(this.clock) : this.burstState(this.clock);
    this.form = s.form;
    this.reveal = s.reveal;
    this.burst = s.burst;
    this.messageAlpha = s.messageAlpha;
    this.glow = s.glow;
    this.state = s;
    return s;
  }

  introState(t) {
    const tl = this.config.timeline;
    const tDark = tl.darknessSeconds;
    const tAwake = tDark + tl.awakeningSeconds;
    const tForm = tAwake + tl.formationSeconds;

    let reveal = 0;
    let form = 0;
    let message = 0;
    let glow = 0;

    if (t < tDark) {
      reveal = 0.16 * smoothstep(0.9, tDark, t);
    } else if (t < tAwake) {
      const u = smoothstep(0, 1, (t - tDark) / tl.awakeningSeconds);
      reveal = 0.16 + 0.64 * u;
      form = 0.055 * u;
    } else if (t < tForm) {
      const u = clamp01((t - tAwake) / tl.formationSeconds);
      reveal = 0.8 + 0.2 * smoothstep(0, 0.32, u);
      form = 0.055 + 0.945 * u;
    } else {
      reveal = 1;
      form = 1;
      const tt = t - tForm;
      message = smoothstep(tl.messageDelaySeconds, tl.messageDelaySeconds + tl.messageFadeSeconds, tt);
      glow = 0.35 + 0.35 * Math.sin(tt * 0.42);
    }
    return { reveal, form, burst: 0, messageAlpha: message, glow };
  }

  burstState(tau) {
    const it = this.config.interaction;
    const collapse = it.collapseSeconds;
    const holdEnd = collapse + it.scatterHoldSeconds;
    const reformEnd = holdEnd + it.reformSeconds;

    let form;
    let burst;
    let message = 0;
    let glow = 0;

    if (tau < collapse) {
      const u = clamp01(tau / collapse);
      form = 1 - smoothstep(0, 1, u);
      burst = smoothstep(0, 1, clamp01(tau / it.burstRiseSeconds));
    } else if (tau < holdEnd) {
      form = 0;
      burst = 1;
    } else if (tau < reformEnd) {
      const u = clamp01((tau - holdEnd) / it.reformSeconds);
      form = smoothstep(0, 1, u);
      const decay = clamp01((tau - holdEnd) / it.burstDecaySeconds);
      burst = 1 - smoothstep(0, 1, decay);
    } else {
      form = 1;
      burst = 0;
      const tt = tau - reformEnd;
      message = smoothstep(this.config.timeline.messageDelaySeconds, this.config.timeline.messageDelaySeconds + this.config.timeline.messageFadeSeconds, tt);
      glow = 0.35 + 0.35 * Math.sin(tt * 0.42);
    }
    // gentle fade of the message during the collapse
    const fadeOut = tau < collapse ? 1 - smoothstep(0, collapse * 0.6, tau) : 0;
    return {
      reveal: 1,
      form,
      burst,
      messageAlpha: tau < collapse ? fadeOut * this.state.messageAlpha : message,
      glow,
    };
  }
}

export { smoothstep, lerp, clamp01 };
