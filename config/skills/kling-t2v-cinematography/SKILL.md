---
name: kling-t2v-cinematography
description: Structure high-velocity, silky-smooth pure Text-to-Video (T2V) prompts for Kling 4.5 / Kling 3.0 theatrical 2D anime action with native multi-shot timestamps and zero slow-motion drift.
---

# Kling 4.5 Pure-T2V Anime Cinematography

> Synthesized from `jnMetaCode/ai-shortfilm-prompts`, `cheercheung/awesome-kling-4-5-usecases`, `flaqai/awesome-kling-4-0`, `Square-Zero-Labs/video-prompting-skill`, and `r/KlingAI_Videos` / `kling.ai` multi-shot T2V benchmarks.

## 1. The 4-Layer Hierarchical Prompt Formula
Kling 4.5 weights the first ~25 tokens heaviest and parses chronological time blocks natively:
1. **Line 1 — Theatrical 2D Style Lock**: Lock crisp 2D hand-drawn ink linework AND high-budget theatrical anime movie compositing immediately:
   > `High-budget theatrical 2D Japanese anime movie sakuga cinematography, ufotable-grade lighting and compositing, crisp delicate black ink linework and cel-shaded 2D anime faces, deep storm-indigo and crimson twilight contrast, luminous colored elemental rim lighting framing each silhouette, layered storm clouds, fluid 2D smear frames, 24fps, zero 3D CGI plastic shaders, zero dull flat gray lighting.`
2. **Persistent Cast & Arena Anchors**: Define unmistakable silhouettes, 1 signature color per fighter, and 1 persistent architectural/sky anchor (e.g., shattered floating stone pillars beneath a crimson storm sky).
3. **Time-Coded Multi-Shot Beats (`[0s-2.5s]`, `[2.5s-5.0s]`, `[5.0s-7.5s]`, `[7.5s-10.0s]`)**: Script 3–4 escalating beats per 10s render. **Always separate `Camera:` from `Action:`** and assign **strictly ONE primary camera verb per beat**.
4. **Physics, Audio & Guardrails**: Specify reactive environment (`storm clouds violently parting`, `shattering stone pillars`, `sparks whipping past lens`), explicit `Audio:` cues for `generate_audio: True`, and `zero text, zero subtitles, zero watermarks`.

## 2. Banning the Kling Slow-Motion / Floaty Bug
- **BANNED WORDS**: Never write `"slow motion"`, `"smooth slow pan"`, `"floating gently"`, or `"hovering slowly"`.
- **REQUIRED VELOCITY ANCHORS**: `"zero slow-motion, blistering high-velocity acceleration, sharp ballistic trajectory, Tame and Tsume snap timing, elongated 2D smear frames, split-second hit stop, 2-frame stark impact flash, continuous moving hold."`

## 3. Proven High-Speed Camera Verbs (1 Per Beat)
- **`rapid lateral tracking dolly keeping pace with [subjects]`** — silky hero-line traversal without camera lag.
- **`continuous high-speed FPV crane dive`** — rides directly alongside curved elemental trails toward the boss.
- **`kinetic whip-pan following the [elemental] arc`** — seamless light-sweep transition between combatants.
- **`aggressive crash push-in, steady framing on impact`** — locks razor-sharp 2D eyes/faces/weapon clashes.
- **`controlled 45° high-speed orbital pull-back`** — huge parallax around shockwaves (**avoid 360° spins**, which warp backgrounds in Kling 4.5).

## 4. Multi-Chapter (60s) Pure-T2V Continuity Checklist
- Repeat the **exact same Line-1 Style Lock + Arena Anchor** verbatim in every chapter.
- End Chapter N on a **directional elemental sweep or impact flash**; open Chapter N+1 emerging directly from that same color/motion vector.
- In post (FFmpeg), bridge chapters with **2-frame B&W/accent impact flashes** on peak hits + **80ms `loudnorm` audio crossfades** at `24fps`.
