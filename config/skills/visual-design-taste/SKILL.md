---
name: visual-design-taste
description: Core visual design principles, perceptual color theory, typography hierarchy, negative space, and anti-slop critique rubric for judging and crafting high-craft interfaces.
---

# Visual Design Taste

Use this skill whenever evaluating whether a UI, desktop rice, or visual layout actually looks cohesive and intentional—not generic "AI slop."

## 1. The 5 Visual Pillars
1. **Visual Hierarchy:** One clear focal point per view. Primary signal commands attention first (size + weight + contrast); metadata stays quiet. If everything shouts, nothing is heard.
2. **Color Theory (60-30-10 Rule):**
   - **60% Neutral Ground:** Deep obsidian, warm charcoal, off-white paper, or muted slate canvas.
   - **30% Structural Surfaces:** Panels, sidebars, bars, cards with subtle tonal separation.
   - **10% Single Accent:** One purposeful accent hue reserved for active states, focus borders, and primary cues. Never let two saturated accents fight.
   - **Contrast:** Aim for WCAG AA (≥4.5:1) on all readable text and icons; avoid light text floating on bright wallpaper regions without a backing pill/scrim.
3. **Typography:**
   - Pair at most **2 families** (e.g., geometric display/UI sans + crisp monospace for telemetry/numbers).
   - Use weight contrast and deliberate scale steps rather than random pixel sizes.
   - Use tabular/monospace figures for live clocks, CPU/RAM counters, and percentages so numbers don't jitter.
4. **Negative Space & Rhythm:**
   - Whitespace is structural, not empty. Group related controls tightly (4–6px); separate unrelated zones generously (12–24px).
   - Match corner radii harmoniously: sharp/architectural (`6–10px`) vs soft/organic (`16–22px`)—never mix clashing geometry randomly.
5. **Restraint:** Remove every element that doesn't earn its pixels. Duplicate clocks, redundant labels, and crowded bars destroy polish.

## 2. Anti-Slop Critique Rubric (Score 1–5 Each)
Before declaring a design finished, visually inspect a real screenshot and score:
- **Philosophy:** Does it have a recognizable point of view (not default settings)?
- **Hierarchy:** Can the eye scan primary → secondary → tertiary in under 2 seconds?
- **Contrast:** Is every label/icon effortlessly readable against its actual background?
- **Restraint:** Zero overlapping pills, zero duplicate indicators, zero visual clutter?
- **Harmony:** Do wallpaper, accent color, typography, borders, and widgets feel like one designed object?

Any score `< 4` requires a targeted polish pass before completion.
