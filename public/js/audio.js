// Synthesized sound: engine (prop or jet), wind, tire rumble, stall horn and crash.
// Browsers only allow audio after a user gesture, so start() is called from a click.

export class SoundEngine {
  constructor() { this.ctx = null; this.muted = false; this.def = null; }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.6;
    this.master.connect(ctx.destination);

    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; data[i] = last * 3.5 + w * 0.15; }
    const noise = () => { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(); return s; };
    const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const filter = (type, f, q = 1) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };

    // propeller engine: buzzy oscillators through a low-pass
    this.propOsc = ctx.createOscillator(); this.propOsc.type = 'sawtooth';
    this.propOsc2 = ctx.createOscillator(); this.propOsc2.type = 'square';
    this.propLP = filter('lowpass', 700, 2);
    this.propGain = gain();
    this.propOsc.connect(this.propLP); this.propOsc2.connect(this.propLP);
    this.propLP.connect(this.propGain).connect(this.master);
    this.propOsc.start(); this.propOsc2.start();

    // jet engine: roaring noise + turbine whine
    this.jetBP = filter('bandpass', 500, 0.6);
    this.jetGain = gain();
    noise().connect(this.jetBP).connect(this.jetGain).connect(this.master);
    this.whine = ctx.createOscillator(); this.whine.type = 'sine';
    this.whineGain = gain();
    this.whine.connect(this.whineGain).connect(this.master); this.whine.start();
    this.abLP = filter('lowpass', 250, 0.7);
    this.abGain = gain();
    noise().connect(this.abLP).connect(this.abGain).connect(this.master);

    // wind
    this.windLP = filter('bandpass', 800, 0.5);
    this.windGain = gain();
    noise().connect(this.windLP).connect(this.windGain).connect(this.master);

    // tire rumble
    this.rumbleLP = filter('lowpass', 120, 1);
    this.rumbleGain = gain();
    noise().connect(this.rumbleLP).connect(this.rumbleGain).connect(this.master);

    // stall horn
    this.horn = ctx.createOscillator(); this.horn.type = 'square'; this.horn.frequency.value = 540;
    this.hornGain = gain();
    const hornLP = filter('lowpass', 1800);
    this.horn.connect(hornLP).connect(this.hornGain).connect(this.master); this.horn.start();

    // cannon: bright noise chopped ~18 times a second
    this.gunBP = filter('bandpass', 1400, 0.7);
    this.gunGain = gain();
    this.gunChop = gain();
    noise().connect(this.gunBP).connect(this.gunChop).connect(this.gunGain).connect(this.master);
    const lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 18;
    const lfoDepth = gain(0.5); lfo.connect(lfoDepth).connect(this.gunChop.gain); this.gunChop.gain.value = 0.5; lfo.start();

    this.noiseBuf = noiseBuf;
  }

  gun(on) {
    if (!this.ctx || on === this.gunOn) return;
    this.gunOn = on;
    this.gunGain.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.015);
  }

  whoosh() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(2500, t + 0.6);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 2);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t); src.stop(t + 2);
  }

  /** Tires spinning up on touchdown. */
  screech(volume = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
    bp.frequency.setValueAtTime(2600, t); bp.frequency.exponentialRampToValueAtTime(1400, t + 0.35);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5 * volume, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.5);
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.6, this.ctx.currentTime, 0.05);
  }

  update(fm, warn) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, d = fm.def, k = 0.08;
    const set = (param, v) => param.setTargetAtTime(v, t, k);
    const alive = !fm.crashed;
    const spool = alive ? fm.spoolPos : 0;
    const V = alive ? fm.airspeed : 0;

    const prop = d.engine === 'prop' && alive;
    set(this.propGain.gain, prop ? 0.05 + spool * 0.16 : 0);
    const rpmHz = 28 + spool * 62 + V * 0.15;
    set(this.propOsc.frequency, rpmHz); set(this.propOsc2.frequency, rpmHz * 0.5);
    set(this.propLP.frequency, 350 + spool * 900);

    const jet = d.engine === 'jet' && alive;
    const heavy = d.mass > 30000;
    set(this.jetGain.gain, jet ? 0.08 + spool * 0.5 : 0);
    set(this.jetBP.frequency, (heavy ? 250 : 350) + spool * 900);
    set(this.whineGain.gain, jet ? 0.008 + spool * 0.02 : 0);
    set(this.whine.frequency, (heavy ? 900 : 1500) + spool * 2500);
    set(this.abGain.gain, jet ? fm.abPos * 0.9 : 0);

    set(this.windGain.gain, Math.min(0.5, (V / 120) ** 2 * 0.4 + (fm.speedBrake * V) / 900));
    set(this.windLP.frequency, 300 + V * 6);
    set(this.rumbleGain.gain, fm.onGround && alive ? Math.min(0.9, fm.groundSpeed / 25) : 0);
    const beep = warn && Math.floor(t * 4) % 2 === 0;
    set(this.hornGain.gain, fm.stall && alive ? 0.06 : beep ? 0.03 : 0);
    this.horn.frequency.setTargetAtTime(fm.stall ? 540 : 900, t, 0.01);
  }

  boom(volume = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800, t); lp.frequency.exponentialRampToValueAtTime(80, t + 2.5);
    const g = ctx.createGain(); g.gain.setValueAtTime(1.6 * volume, t); g.gain.exponentialRampToValueAtTime(0.001, t + 3);
    src.connect(lp).connect(g).connect(this.master);
    src.start(t); src.stop(t + 3);
  }
}
