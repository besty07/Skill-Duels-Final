# SkillDuels — Quiz Content Guide

This document describes the seed question bank in `server/data/questions.json`, the authoring
rules every question must satisfy, and how to extend the bank (via the seed file or the admin
panel). It supports FR-08 (skill categories), FR-09 (admin question management) and AC-06
(newly added questions are available to subsequent matches).

## 1. Files

| Path | Purpose |
|---|---|
| `server/data/questions.json` | Seed dataset: 3 categories, 45 original multiple-choice questions. |
| `server/data/validate_questions.py` | Stand-alone validator (schema, balance, independent re-computation of every answer). `python3 server/data/validate_questions.py` exits 0 when the bank is clean. |
| `docs/CONTENT.md` | This guide. |

The seed runner (`server/seed/seed.js`) reads the dataset and upserts
categories by `slug` and questions by `(category, text)`. Re-running the seed never duplicates
content; editing a prompt's wording creates a new question and leaves the old one in place, so
retire old wording through the admin panel if needed.

## 2. Dataset format

```json
{
  "categories": [
    { "name": "Technical", "slug": "technical", "description": "…", "icon": "💻" }
  ],
  "questions": [
    {
      "category": "technical",
      "prompt": "Which HTTP status code indicates that the requested resource could not be found on the server?",
      "options": ["200", "301", "404", "500"],
      "correctIndex": 2,
      "explanation": "404 Not Found means the server could not locate the requested resource. …",
      "difficulty": "easy",
      "timeLimitMs": 15000
    }
  ]
}
```

### Category fields

| Field | Type | Rules |
|---|---|---|
| `name` | string | Display name, unique (the API returns 409 on duplicate names). |
| `slug` | string | `[a-z0-9-]+`, unique; the stable key used by questions and by the seed upsert. |
| `description` | string | One sentence shown in category pickers. |
| `icon` | string | *Optional.* Single emoji; matches the `Category.icon` field in `docs/CONTRACT.md`. |

### Question fields

| Field | Type | Rules |
|---|---|---|
| `category` | string | Must equal a category `slug` in the same file. |
| `prompt` | string | The question text. Must be a complete, self-contained question (ends with `?`). |
| `options` | string[4] | Exactly four non-empty, mutually distinct answers. |
| `correctIndex` | integer 0–3 | Index of the single correct option. |
| `explanation` | string | Shown in the reveal phase and in post-match review; shows the working or the rule. |
| `difficulty` | `easy` \| `medium` \| `hard` | See the rubric in §5. |
| `timeLimitMs` | integer | *Optional.* 5000–60000 per `docs/CONTRACT.md`; defaults to `MATCH_QUESTION_MS` (15000) when omitted. |

### Mapping onto the API/DB shape

The dataset deliberately uses the same names as the admin API wherever possible. The seed runner
only needs two renames:

| Dataset | `docs/CONTRACT.md` Question | Note |
|---|---|---|
| `category` (slug) | `categoryId` | Resolve slug → `_id` after upserting categories. |
| `prompt` | `text` | Upsert key together with `categoryId`. |
| `options`, `correctIndex`, `difficulty`, `explanation`, `timeLimitMs` | same | Pass through unchanged. |
| — | `isActive` | Default `true`. |

Players never receive `correctIndex` or `explanation` before the reveal phase; the server strips
them from the question payload (see `docs/CONTRACT.md` §3.4).

## 3. Categories

| Slug | Name | Scope |
|---|---|---|
| `technical` | Technical | JavaScript semantics, HTTP, Git, HTML/CSS, data structures, algorithm complexity, number bases, JWT structure. |
| `aptitude` | Aptitude | Percentages, averages, ratios, speed–distance–time, simple and compound interest, work-rate, pipes and cisterns. |
| `logical` | Logical Reasoning | Syllogisms, odd-one-out, letter/number series, directions, calendar, coding–decoding, seating and ordering, blood relations, knights-and-knaves, mislabelled boxes, set counting. |

The contract's seed section also mentions an optional "General Knowledge" category; it is **not**
part of this dataset. Add it as a fourth entry in `categories` plus ≥ 15 questions if wanted; the
validator's per-category expectation (15 each) is the only thing to adjust.

## 4. Current bank at a glance

Produced by `validate_questions.py` on the shipped file:

| Metric | Value |
|---|---|
| Questions | 45 (15 per category) |
| Difficulty per category | 5 easy / 5 medium / 5 hard |
| Correct-answer position | index 0: 10, index 1: 11, index 2: 12, index 3: 12 |
| Per-category position spread | every category uses each index 3–4 times |
| Time limits | easy 15 s, medium 20 s (seating puzzle 25 s), hard 30 s |
| Duplicate prompts / duplicate options | none |

A balanced answer-position spread matters because a 7-question match samples randomly; a bank
where "C" is right 60% of the time rewards guessing instead of skill.

## 5. Difficulty rubric

| Level | Definition | Typical time | Examples in the bank |
|---|---|---|---|
| `easy` | One fact or one arithmetic step; a secondary-school student should answer in under 10 s. | 15 s | 15% of 200; LIFO structure; letter series A, C, E, G. |
| `medium` | Two steps, or one step with a well-known trap distractor. | 20 s | Profit % on cost price; `"5" + 3` in JavaScript; seating with one elimination. |
| `hard` | Three or more steps, a counter-intuitive result, or a deduction that must be proved by contradiction. | 30 s | Average speed over two legs (40, not 45 km/h); knights and knaves; mislabelled boxes; quicksort worst case. |

Difficulty is about reasoning load, not obscurity. Nothing in the bank requires memorised trivia
beyond first-year programming or school mathematics.

## 6. Authoring rules (all 45 questions were checked against these)

1. **Exactly one defensible answer.** If a reasonable reader could argue for a second option,
   rewrite the prompt. Example: "which sort has best case O(n)?" was rejected because both
   insertion sort and flagged bubble sort qualify.
2. **State every assumption in the prompt.** Puzzles name the number of people ("a race between
   four friends"), the facing direction, the gender needed for a relation puzzle ("Riya, a woman"),
   and the exact rules ("every label is on the wrong box").
3. **Four options, no "all/none of the above".** Those options make shuffling impossible and are
   usually a sign the item is under-specified.
4. **Distractors are plausible mistakes**, not noise: the non-reduced percentage (57.6), simple
   instead of compound interest (200 vs 210), the naive mean of two speeds (45 vs 40), 0x255 for
   decimal 255, `8` for `"5" + 3`.
5. **Numeric and ordinal options are listed in ascending order** (numbers, days of the week,
   compass points clockwise). It looks deliberate to players and prevents "the odd-looking option
   is the answer" guessing. Position is varied by choosing distractors above or below the answer.
6. **Explanations show the working** in one to three sentences so the reveal phase teaches
   something. Include the trap when there is one ("Profit percentage is always calculated on the
   cost price").
7. **Plain text only.** No images, colour cues, LaTeX or Unicode superscripts that screen readers
   may skip; use `x`, `/`, `^2`, `->`. Units go on the option ("60 km/h", "$900").
8. **Locale-neutral and time-stable.** Use `$` without naming a country, metric units, and no
   facts that change (current versions, "latest" releases, prices, office-holders).
9. **Original content.** Every item was written for SkillDuels; classic puzzle *forms*
   (knights and knaves, mislabelled boxes) are public-domain structures, but the wording, names and
   numbers here are our own.
10. **Keep prompts under ~320 characters** so they fit a tablet-width card next to a countdown
    timer (NFR-06). The longest shipped prompt (the mislabelled-boxes puzzle) is 313 characters;
    the longest option is 59.

## 7. Review checklist for new questions

Run through this before adding a question through the admin panel or the seed file:

- [ ] Prompt reads as a complete question with no outside context required.
- [ ] Recompute the answer from scratch (do not copy from the explanation).
- [ ] Each of the three distractors is wrong for a nameable reason.
- [ ] No option duplicates another after trimming/case-folding.
- [ ] `correctIndex` points at the recomputed answer (count from 0).
- [ ] Difficulty matches the rubric; `timeLimitMs` matches the difficulty band.
- [ ] Explanation would convince a player who picked a distractor.
- [ ] Run `python3 server/data/validate_questions.py` (seed file) — add a line to its `checks`
      table so the answer is recomputed independently of the JSON.

## 8. Adding content

**Through the admin panel (FR-09, AC-06).** `POST /api/admin/questions` with
`{ categoryId, text, options[], correctIndex, difficulty, explanation, timeLimitMs }` or
`POST /api/admin/questions/bulk` for a batch. New active questions are eligible for the very next
match in that category because matches sample from the live collection at creation time.

**Through the seed file.** Append to `questions` (and `categories` for a new slug), run the
validator, then `npm run seed`. Because the upsert key is `(category, prompt)`, fixing a typo in a
prompt inserts a *second* question; deactivate or delete the old one in the admin panel.

## 9. Known limitations / backlog

- 45 questions is enough for distinct 7-question matches but repeat exposure will grow with heavy
  play; a target of ≥ 40 per category is recommended before a public pilot.
- No image, code-block or multi-select question types; the schema is text-only by design for
  accessibility and real-time payload size.
- No per-question analytics (facility index, discrimination). `Match.review` data in the contract
  is sufficient to compute these later.
- "General Knowledge" category from the contract's seed note is not included (see §3).
