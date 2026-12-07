# Nano Banana Prompting Guide (for `gemini-api image` in VibeCodeTM)

Distilled from Google Cloud's *Ultimate Prompting Guide for Nano Banana* (Nano Banana 2 / `gemini-nano-banana-2.1` and Nano Banana Pro).

## 1. Model & CLI Capabilities

- **Default VibeCodeTM model:** `gemini-nano-banana-2.1` (Gemini 3.1 Flash Image; 131,072 input tokens, web-search grounded, `512` / `1K` / `2K` / `4K` output).
- **Pro alternative:** Nano Banana Pro (Gemini 3 Pro Image; 65,536 input tokens, `1K` / `2K` / `4K`).
- **Aspect ratios:** `1:1`, `3:2`, `2:3`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9` (plus ultra-wide/tall `1:4`, `4:1`, `1:8`, `8:1` on Nano Banana 2).
- **Reference inputs:** up to **14 reference images** (`-i ref1.png -i ref2.png ...`, PNG/JPEG/WEBP/HEIC/HEIF) to lock subject/style/composition.
- **Provenance:** all generated images carry C2PA Content Credentials and SynthID watermarks.

## 2. Four Core Rules

1. **Be specific:** specify exact subject, lighting, materials, framing, and environment — avoid vague keywords.
2. **Use positive framing:** state what IS in the scene instead of negative exclusions (write `"empty sunlit street"` instead of `"no cars"`).
3. **Direct the camera:** use photographic terms (`"low-angle shot"`, `"aerial view"`, `"shallow depth of field f/1.8"`, `"macro lens"`).
4. **Start with a strong action verb & iterate:** begin with `Generate...`, `Transform...`, `Replace...`, `Composite...`, and refine conversationally via `-i <prev_image>`.

## 3. Five Prompting Frameworks & CLI Recipes

### Framework 1 — Image Generation
- **Text-to-image (no references):**
  `[Subject] + [Action] + [Location/context] + [Composition] + [Style]`
  ```sh
  gemini-api image "Generate an editorial architectural photograph of a brushed anodized aluminum desk workstation [Subject] with warm morning light streaming across a matte slate surface [Location/context], low-angle three-quarter medium shot, f/2.8 [Composition], crisp modern industrial aesthetic, natural film grain [Style]" \
    --aspect-ratio 16:9 --image-size 2K \
    --body '{"response_format": {"mime_type": "image/jpeg"}}' \
    --no-interactive --out ./assets/hero.jpg
  ```
- **Multimodal (with reference images):**
  `[Reference images] + [Relationship instruction] + [New scenario]`
  ```sh
  gemini-api image "Using the first image as the geometric structure and the second image as the brushed copper and glass material palette, transform this into a clean SaaS hardware hero visual resting on dark basalt in soft studio rim lighting." \
    -i ./refs/wireframe.png -i ./refs/palette.png \
    --aspect-ratio 16:9 --image-size 2K --no-interactive --out ./assets/hero-ref.png
  ```

### Framework 2 — Image Editing & Style Transfer
- **Semantic masking / conversational edit:** specify *exactly what changes* and *explicitly state what must stay identical*.
  ```sh
  gemini-api image "Change the background surface behind the laptop to warm limestone while keeping the laptop screen UI, keyboard, and lighting shadows completely unchanged." \
    -i ./assets/hero.jpg --no-interactive --out ./assets/hero-edit.jpg
  ```
- **Composition / style transfer:** pass base image + object/style reference with `-i base.png -i style.png`.

### Framework 3 — Real-Time Web Search Grounding
- **Formula:** `[Source/Search request] + [Analytical task] + [Visual translation]`
- Use when the graphic needs live real-world facts (current weather, landmark look, seasonal context) before rendering.

### Framework 4 — Text Rendering & Localization (Posters, Mockups, Diagrams)
1. Enclose exact rendered words in **quotes**: `"VibeCode Studio"`, `"START FREE"`.
2. Specify typography style/weight/face: `"bold geometric sans-serif"`, `"thin condensed uppercase"`, `"hand-lettered brush script"`.
3. **Text-first hack:** finalize exact headline/subhead copy *first* before calling `gemini-api image`; write prompt in English/Russian and explicitly state the target text language if localizing.

### Framework 5 — Prompting Like a Creative Director (Studio Controls)
Specify all four layers for premium web assets:
1. **Lighting:** `"three-point softbox setup"`, `"chiaroscuro high-contrast rim light"`, `"golden hour backlighting with long soft shadows"`.
2. **Camera, lens & focus:** `"medium-format camera, 50mm lens, f/1.8 shallow depth of field"`, `"wide-angle architectural lens"`, `"macro close-up"`.
3. **Color grading & film stock:** `"muted cool slate and deep ink color grading"`, `"subtle 1980s analog film grain"`, `"high-contrast crisp studio monochrome"`.
4. **Materiality & texture:** `"matte anodized titanium"`, `"frosted smoked glass"`, `"raw concrete"`, `"woven navy tweed"` — never generic `"plastic"` or `"nice texture"`.

## 4. Web Asset Presets

- **Hero banner / section backdrop:** `--aspect-ratio 16:9` or `21:9`, `--image-size 2K`, leave calm negative space on the text-overlay side (`"clean uncluttered dark negative space on the left third for white headline legibility"`).
- **Feature / bento card visual:** `--aspect-ratio 4:3` or `1:1`, `--image-size 1K` or `2K`, match the exact surface hex/mood from the project's `DESIGN.md`.
- **Mobile promo / story frame:** `--aspect-ratio 9:16`, `--image-size 1K`.
