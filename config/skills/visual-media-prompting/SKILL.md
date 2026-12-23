---
name: visual-media-prompting
description: Craft high-precision prompts for AI image and video generation models (Imagen, Nano Banana, Flux, Kling, Veo, Seedance) using cinematography, lighting, composition, and temporal motion grammar.
---

# Visual & Media Prompting

Use this skill when creating or refining prompts for text-to-image, image-to-image, text-to-video, or image-to-video models.

## 1. Image Prompt Formula
Order visual elements from highest compositional weight to finest detail:
1. **Subject & Action:** Concrete physical subject, pose, expression, clothing, materials.
2. **Composition & Camera:** Shot size (extreme close-up, medium, wide, establishing), angle (low-angle, eye-level, Dutch, overhead), lens feel (35mm, 85mm shallow DOF, anamorphic).
3. **Environment & Depth:** Foreground, midground, background elements that ground the scene.
4. **Lighting & Atmosphere:** Key light direction, quality (rim light, golden hour, volumetric fog, neon reflections, chiaroscuro), color palette.
5. **Style & Medium:** Photorealistic film still, cel-shaded sakuga anime, oil painting, 3D octane render, editorial magazine — name concrete visual traits, not empty buzzwords ("8k masterpiece trending on artstation").

## 2. Video Prompt Formula (Temporal Structure)
Video models fail when given static descriptions or too many simultaneous cuts. Structure around **one continuous shot** (or explicit timestamped beats):
- **0–2s (Opening state):** Framing, subject posture, initial environment.
- **2–6s (Primary motion):** One clear, physically coherent action + explicit camera movement (slow dolly-in, orbital pan, handheld tracking, whip-pan).
- **6–8s (Payoff / settle):** Secondary motion (cloth, sparks, dust, hair, camera settle) and final framing.
- **Physics & Consistency:** Specify lighting continuity, material behavior (water spray, fabric drag, impact shockwave), and avoid teleporting or morphing objects.

## 3. Precision Upgrades
- **Show, don't label:** Replace "epic dramatic lighting" with "harsh backlit rim light cutting through drifting ash, deep cobalt shadows, warm amber highlights on wet stone".
- **Limit subject count:** 1–2 focal subjects per shot yield far higher anatomical and temporal coherence than crowded scenes.
- **Negative / Avoidance Cues:** Only include specific failure preventions when the target model supports negative prompts (e.g., no watermarks, no text overlays, no static freeze-frame).
- **Aspect Ratio & Purpose:** Always align composition with target framing (`16:9` widescreen, `9:16` vertical, `1:1` square) and leave clean negative space if UI/text will be overlaid later.
