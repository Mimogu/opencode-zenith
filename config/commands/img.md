---
description: Create or edit an image with generate_image
agent: build
---

Image request: $ARGUMENTS

Use the native `generate_image` tool once per requested image. Pass the visual
description as `prompt`, source or reference images in `images`, and any
requested `aspect`, `resolution`, or output `path`. Omit `model` unless the
user explicitly requested one.

Wait for the background completion notification without polling. Verify the
actual saved path with `file` and report the absolute path and dimensions
when available. If the tool is unavailable or fails, report the issue and
stop. Do not retry automatically or switch backends.
