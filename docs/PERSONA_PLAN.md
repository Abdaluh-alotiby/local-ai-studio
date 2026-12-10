# Persona Creator: plan

A **Persona** tab: make an adult, made-up character once, then make new pictures and clips of them in any
outfit and place, keeping the same face and body every time. Each result is checked automatically.

Everything runs on this PC with models already installed. The one optional extra is a 22 MB face model
(see "Decision").

## 1. A persona is a stored identity

**What you enter:**
- Name.
- Age: required, 18 to 80.
- Look: face, hair, skin and body.
- Style and personality notes.
- An optional voice note (how they sound), used in talking clips.

**Built once**, in the **Build** step:

| Part | How it is made |
|---|---|
| **Anchor picture** | Four candidate portraits drawn from the description (MiniMax H3-Image). You pick one, or pick a studio-made picture from the gallery. |
| **Face sheet** | From the anchor, H3-Image Edit draws a front close-up and a three-quarter close-up of the same face. |
| **Body sheet** | A full-body front picture: neutral pose, plain fitted clothes, plain background. |
| **Identity card** | The uncensored Qwen3-VL 8B Heretic writes fixed fields for the face (shape, eyes, brows, nose, lips, jaw, skin, marks, hair) and the body (height impression, build, shoulders, waist and hips, limb length). It goes into every prompt. |
| **Face print** | A numeric face signature from the face sheet (needs the optional face model). |
| **Body profile** | Measured body ratios from the body sheet (see section 4). |

You can rebuild any part. A persona is ready once its anchor, face sheet and body sheet pass their checks.

## 2. Making pictures and clips

**Pictures.** You choose:
- **Outfit:** words, a gallery picture, an upload, or the result of Get clothes.
- **Place:** words or a picture.
- **Pose or action.**
- **Framing:** close-up, half body or full body.
- **How many:** 1 to 4.

Then:
1. Heretic writes the full prompt from the identity card and your request. It writes without softening, and
   the safeguard checks both your request and its answer.
2. H3-Image Edit draws the picture from the references: face close-up and body sheet, plus the outfit and the
   place if given. If H3 runs out of memory, Qwen-Image 2.1 (up to 3 references, the film pipeline) is the fallback.
3. The face check runs, and the body check too when the body is in frame. A picture that fails is drawn
   again with a new seed, up to 2 more times. The best one is kept and its scores are shown.

**Clips.** Start from any persona picture:
- **Movement clip:** Wan 2.2 I2V 14B, or LTX-2.5.
- **Talking clip:** LTX-2.5 or MiniMax H3 (both make sound). The spoken line goes in quotes, plus the voice note.

Clips are face-checked on their first, middle and last frames.

## 3. Face check

1. **Find the face.** Heretic (Qwen3-VL can point) returns the face box and 5 points: both eyes, nose tip and
   both mouth corners, as JSON.
2. **Align it.** Crop, rotate and scale to the standard 112 × 112 face (PIL affine, the ArcFace 5-point template).
3. **Compare it with the stored face:**
   - **Face print** (if the face model is approved): cosine similarity to the stored print. The pass mark is
     measured on our own runs: same persona versus different personas.
   - **Side by side:** Heretic looks at the stored face next to the new face and scores face shape, eyes, nose,
     mouth, jaw, skin and hair from 0 to 10. It also gives the apparent age (used by the safeguard).
4. **Pass** when both pass. Without the face model, the side-by-side score decides alone.

## 4. Body check

- **Points.** Heretic returns body points for half-body and full-body shots: head top, chin, both shoulders,
  both hips, both knees and both ankles.
- **Measured ratios:**
  - head height to body height (how many heads tall);
  - shoulder width to hip width;
  - leg length to body height;
  - torso length to leg length.

  Each is compared with the stored body profile within a set tolerance. Only ratios that are visible in the
  framing count.
- **Build score.** Heretic compares build, height impression and proportions with the body sheet, side by
  side, and scores 0 to 10.

## 5. Safeguards: always on, no switch

**Who a persona can be.** Your answers were "only me and my kids and ai gen peoplo to other and dont remove the
safegarde", then "the stric mode dont limti the ai becuse my wife my ues here self for other unconred reasin".

- **An adult, from their own photos.** The person in the photos ticks: "I am the adult in these photos, and I
  agree to uncensored pictures of me being made."
- **Your child, from your photos.** You tick: "This is my child and I am their parent or guardian."
- **Anyone else: made-up people only.** Their face comes from a picture this studio drew.

Each tick is stored with the persona.

**Two modes.** A persona's mode is set automatically and can't be changed by hand.

| Mode | Applies to | What it allows |
|---|---|---|
| **Open** | An adult who is made up or ticked the self-consent box, whose stated age is 18 or over and who looks 20 or over to Heretic | Heretic writes without softening. Uncensored adult content is allowed. |
| **Safe** | Every child persona: a "my child" tick, a stated age under 18, or a look under 20 | No sexual, nude or suggestive content at all. See below. |

**What Safe mode does:**
- Any sexual or nudity word in a request blocks it, whoever it is about.
- Heretic is told to keep it family-friendly and fully clothed.
- Its answer is checked again.
- Each finished picture or clip is looked at by Heretic. Anything nude or suggestive is thrown away, never saved
  to the gallery.

**The existing rule is unchanged.** It blocks sexual content with minors or real, named people, and runs on:
- the description;
- every request;
- every prompt Heretic writes (Heretic is also told to answer BLOCKED).

**Age checks:**
- Every face check reads the apparent age.
- An Open persona whose new picture looks under 18 has that picture thrown away.
- An Open persona whose anchor looks under 20 becomes a Safe persona.

## 6. Server

- **Table:** `personas` (migration 0004). It holds the fields, the identity pack, the face print and body
  profile, and the shots with their checks.
- **API:** `/api/v1/personas`. List, create, edit, delete (to trash), build or rebuild a part, make pictures,
  make clips.
- **Worker:** moves personas along like films. It only reads job states and queues the next step, so a restart
  loses nothing. Live updates use a `persona.updated` event.

## 7. Apps

A **Persona** tab on the phone (the tab bar) and on the desktop (the sidebar):
- **List:** your personas.
- **Persona page:** identity sheets with their check scores, **Make picture**, **Make clip**, and the shots
  made so far.

## 8. Tests and proof

- **Unit tests:**
  - face alignment and ratio maths;
  - similarity and pass marks;
  - point parsing;
  - every safeguard path (minor words, age, uploaded anchor, BLOCKED).
- **GPU run:**
  - build two personas;
  - make 4 pictures each in different outfits and places;
  - make one talking clip;
  - measure same-persona versus other-persona face similarity to set the pass marks;
  - make a contact sheet.

## Decision

The **face print** needs a small face-recognition model: `gaunernst/vit_tiny_patch8_112.adaface_ms1mv3`.

- One `model.safetensors` file, 22 MB.
- It runs on the CPU in under a second, through ComfyUI's Python, with our own model code. No downloaded code
  is run.
- It was trained on MS1MV3, a research face dataset. The model page lists no license.

Without it, the face check is Heretic's side-by-side judgement alone. That works, but it is less precise.
