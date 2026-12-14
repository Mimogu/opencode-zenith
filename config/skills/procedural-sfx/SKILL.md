---
name: procedural-sfx
description: >
  Studio-grade procedural game SFX synthesis and high-density combat mixing (bullet heavens,
  action roguelites, arcade games): 44.1 kHz biquad-filtered layered WAV synthesis (sub-bass
  thump, filtered transient, warm harmonic body, soft-clipping), pentatonic pickup chimes,
  Godot 4 SFX bus LowPass + Limiter DSP chain, per-SFX cooldown throttling, and tight pitch
  control. Use when generating procedural game SFX or fixing harsh, buzzy, fatiguing, or
  spammy sound effects. Not for background music composition or voice acting.
---

# Procedural Game SFX & High-Density Combat Mixing

Procedural SFX sound cheap and annoying when they use naive 22 kHz aliased square/sawtooth
waves, piercing high frequencies (>6 kHz), wide random pitch jumps, or unthrottled spam on
every frame. Studio-quality procedural SFX feel **warm, tactile, punchy, and non-fatiguing**
even when 100+ enemies are on screen.

## Core Principles (Non-Negotiable)

1. **44.1 kHz, 16-bit PCM, Soft-Clipped & Normalized:**
   - Always synthesize at `SR = 44100` (never 22050 Hz, which aliases aggressively).
   - Never use raw naive `square` (`1 if sin >= 0 else -1`) or `saw` waves directly — either
     use **warm sine/triangle + controlled 2nd/3rd harmonics**, or pass every oscillator
     through a **2-pole biquad low-pass / band-pass filter** and `math.tanh()` soft-saturation.
   - Normalize peak amplitude cleanly to `-3 dBFS` (`0.70`) with gentle attack (`2–6 ms`, no
     DC clicks) and smooth exponential release tail (never hard-truncated at sample end).

2. **Layer Every Impact (Attack + Body + Tail):**
   - **Attack (5–20 ms):** Short band-pass filtered noise burst (`1.2–3.5 kHz`) or crisp pitch-drop
     click for tactile snap without harsh sibilance.
   - **Body (30–140 ms):** Pitch-swept sine/triangle thump (e.g. `160 Hz -> 55 Hz` for hits,
     `260 Hz -> 90 Hz` for heavy impacts, `110 Hz -> 42 Hz` for boss slams).
   - **Tail (optional, 60–250 ms):** Warm low-passed shimmer, wooden/glass harmonic ring, or
     soft air whoosh.

3. **Bullet-Heaven & Horde Mixing Rules (Prevent Ear Fatigue):**
   - **Godot `SFX` Bus DSP Chain (`default_bus_layout.tres` or `AudioServer`):**
     - `AudioEffectLowPassFilter` (`cutoff_hz = 5200.0`, `resonance = 0.5`) to shave off
       abrasive digital "icepick" highs when sounds stack.
     - `AudioEffectCompressor` or `AudioEffectLimiter` (`ceiling_db = -1.0`, `threshold_db = -4.0`)
       at the **end** of the `SFX` bus so 20 simultaneous hits never clip or blow out ears.
   - **Per-SFX Cooldown Throttling (Mandatory):**
     - Track `last_played_ms[sfx_name]` and enforce minimum intervals:
       - `hit` / enemy hurt: `75–95 ms` (and quiet: `-8 to -10 dB`)
       - `crit`: `90–120 ms` (crisp punchy accent, `-4 dB`)
       - `weapon_fire` (rapid auto-fire): `85–120 ms` (soft, warm, `-9 to -12 dB`)
       - `xp` / coin pickup: `55–75 ms` with **musical pentatonic pitch stepping**
       - `enemy_die`: **silence or ultra-soft throttled pop (`100 ms`, `-11 dB`) for trash mobs**;
         reserve dramatic shatter/explosion SFX for **Elites and Bosses**!
   - **Tight Pitch Variation:**
     - Use `randf_range(0.95, 1.05)` for hits and weapons (never `0.7–1.4`, which sounds erratic).
     - For XP / gem pickups, step cleanly up a **C-major / D-major pentatonic scale**
       `[1.0, 1.122, 1.260, 1.498, 1.682, 2.0]` on rapid pickups and reset to `1.0` after `0.55 s`
       of silence. Keep XP chimes as warm marimba/kalimba bell harmonics (`440–880 Hz` fundamental,
       NOT >2 kHz piercing beeps).

## Python DSP Reference Helpers (Zero External Dependencies)

```python
import math, random, struct, wave

SR = 44100

def biquad_lpf(samples, cutoff_hz, q=0.707):
    """2-pole Butterworth/resonant low-pass filter — removes harsh digital highs."""
    w0 = 2.0 * math.pi * min(cutoff_hz, SR * 0.45) / SR
    cos_w0, sin_w0 = math.cos(w0), math.sin(w0)
    alpha = sin_w0 / (2.0 * q)
    b0 = (1.0 - cos_w0) * 0.5
    b1 = 1.0 - cos_w0
    b2 = b0
    a0 = 1.0 + alpha
    a1 = -2.0 * cos_w0
    a2 = 1.0 - alpha
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0
    x1 = x2 = y1 = y2 = 0.0
    out = []
    for x0 in samples:
        y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1 = x1, x0
        y2, y1 = y1, y0
        out.append(y0)
    return out

def biquad_bpf(samples, center_hz, q=1.5):
    """2-pole band-pass filter — ideal for tactile noise transients and whooshes."""
    w0 = 2.0 * math.pi * min(center_hz, SR * 0.45) / SR
    cos_w0, sin_w0 = math.cos(w0), math.sin(w0)
    alpha = sin_w0 / (2.0 * q)
    b0 = alpha; b1 = 0.0; b2 = -alpha
    a0 = 1.0 + alpha; a1 = -2.0 * cos_w0; a2 = 1.0 - alpha
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0
    x1 = x2 = y1 = y2 = 0.0
    out = []
    for x0 in samples:
        y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1 = x1, x0
        y2, y1 = y1, y0
        out.append(y0)
    return out

def soft_master(samples, target_peak=0.72, drive=1.35):
    """Warm tanh saturation, fade-out tail safety, and peak normalization."""
    n = len(samples)
    fade = min(int(SR * 0.008), n // 4)
    out = [math.tanh(s * drive) for s in samples]
    for i in range(fade):
        out[n - 1 - i] *= i / max(1, fade)
    peak = max((abs(s) for s in out), default=1.0)
    scale = target_peak / peak if peak > 1e-6 else 1.0
    return [s * scale for s in out]
```

## Godot 4 SFX Bus & Throttled Player Pattern

```gdscript
func _configure_sfx_bus() -> void:
    var sfx_idx: int = AudioServer.get_bus_index(&"SFX")
    if sfx_idx == -1:
        return
    # Ensure LPF + Limiter on SFX bus (idempotent)
    var has_lpf := false
    var has_lim := false
    for i in range(AudioServer.get_bus_effect_count(sfx_idx)):
        var fx := AudioServer.get_bus_effect(sfx_idx, i)
        if fx is AudioEffectLowPassFilter: has_lpf = true
        elif fx is AudioEffectLimiter: has_lim = true
    if not has_lpf:
        var lpf := AudioEffectLowPassFilter.new()
        lpf.cutoff_hz = 5200.0
        lpf.resonance = 0.5
        AudioServer.add_bus_effect(sfx_idx, lpf)
    if not has_lim:
        var lim := AudioEffectLimiter.new()
        lim.ceiling_db = -1.0
        lim.threshold_db = -4.0
        AudioServer.add_bus_effect(sfx_idx, lim)
```

## Verification Checklist
- Confirm every generated `.wav` is **44100 Hz, 16-bit**, peak <= `-1 dBFS`, no DC offset or clipping.
- Confirm `SFX` bus has `AudioEffectLowPassFilter` + `AudioEffectLimiter` configured.
- Run `check_audio_buses.gd` (from `godot-audio`) and `check_godot_project.py` (from `godot-nodes-scenes`) with 0 errors.
- Run headless tests verifying SFX cooldown throttling, pentatonic XP pitch stepping, and zero runtime errors.
