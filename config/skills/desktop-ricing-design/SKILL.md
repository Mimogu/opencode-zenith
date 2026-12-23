---
name: desktop-ricing-design
description: Practical visual design and engineering playbook for Hyprland, Wayland, and Quickshell (end4-pC) desktop setups—balancing high-craft aesthetics with screen resolution ergonomics and iGPU performance.
---

# Desktop Ricing Design (Hyprland + Quickshell / end4-pC)

## 1. Resolution-Aware Ergonomics
- **Compact laptops (`1366x768`, `1280x800`):**
  - Vertical pixels are scarce; horizontal pixels are abundant. A **slim vertical left rail** reclaims 100% of vertical workspace height and prevents top-bar pill collisions.
  - Keep gaps tight-to-balanced (`4–6px` inner, `8–10px` outer), rounding crisp (`6–14px`), and desktop clock fonts proportioned (`64–78px`, never `110px+`).
  - Avoid persistent docks that eat vertical space; use either no dock or `hoverToReveal`.
- **1080p / 1440p / 4K:** Can support wider horizontal island bars, larger gaps (`8–16px`), and multi-widget desktop dashboards.

## 2. Wallpaper-First Harmony
- In Material You (`matugen`) desktops, the **wallpaper IS the color system**.
- Choose wallpapers with **clean negative space** where desktop widgets sit, and a **clear dominant + accent color** (avoid muddy mid-gray photos or cluttered collages).
- Match `scheme-fidelity` or `scheme-content` when you want rich, true accents; `scheme-neutral` or `scheme-monochrome` for stark editorial minimalism.

## 3. Hardware-Aware Polish (iGPU Friendly)
- Keep blur passes at `2` (`size: 4–6`) rather than `3–4` on integrated GPUs (Intel HD/UHD).
- Preserve compositor performance flags (`direct_scanout`, `new_render_scheduling`, `noise = 0.0`) in `~/.config/hypr/custom/general.lua`.
- For live video wallpapers, always transcode to native display resolution H.264 `yuv420p` for VAAPI hardware decode.

## 4. Mandatory Verification Workflow
1. Always back up `config.json` and save a restorable preset before applying a new look.
2. Sync both `~/.config/illogical-impulse/config.json` AND `~/.config/hypr/hyprland/shellOverrides/main.lua`, then run `hyprctl reload`.
3. Capture real screenshots with `grim` (both with windows open AND on an empty workspace if possible) and visually inspect for clipping, overlap, readability, and balance before finishing.
