# Basics of RLHF and HITL (hitl-basics-rlhf): credits and sources

## Images

| File | What | Author / source | Licence | Changes |
|---|---|---|---|---|
| `cover.jpg` | Data annotators discussing the correct labeling of a dataset | Nacho Kamenov & Humans in the Loop / Better Images of AI (https://betterimagesofai.org). Commons: https://commons.wikimedia.org/wiki/File:NachoKamenov-Humansin_the_LoopDataannotators_discussing_the_correct_labeling_of_a_dataset-3543x2362.jpg | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | Resized from 3543x2362 to 1400 wide, centre-cropped to 1400x788, JPEG q80 |
| `photo-annotators.jpg` | Data annotators labeling data | Nacho Kamenov & Humans in the Loop / Better Images of AI. Commons: https://commons.wikimedia.org/wiki/File:Data_annotators_labeling_data_by_Nacho_Kamenov_%26_Humans_in_the_Loop.jpg | CC BY 4.0 | Resized from 2362x3543 to 1200x1800 (no crop), JPEG q80 |
| `series-map.svg`, `d1-feedback-loop.svg`, `d2-comparison-anatomy.svg`, `d3-feedback-hub.svg`, `d4-three-biases.svg` | Original diagrams | HITL School (own work) | Own work | — |

Licence metadata checked through the Commons API (`extmetadata`) on 2026-12-30: LicenseShortName "CC BY 4.0", Artist "Nacho Kamenov and Humans in the Loop", Credit "BBC, Better Images of AI", no restrictions. The photos are staged images made by Better Images of AI to depict annotation work (outline v3 A2 exception); they are used only to show annotation in general.

In-course credit lines (Better Images of AI format, outline v3 A3):
- Page 1.1 (cover): "Cover photo: Nacho Kamenov & Humans in the Loop / Better Images of AI / Data annotators discussing the correct labeling of a dataset / CC-BY 4.0"
- Page 1.2 (under the photo): "Photo: Nacho Kamenov & Humans in the Loop / Better Images of AI / Data annotators labeling data / CC-BY 4.0"

## Sources (all fetched or title-checked on export.arxiv.org, 2026-12-30)

| Claim in the course | Source |
|---|---|
| InstructGPT answers preferred over a much larger model (1.1) | OpenAI, Aligning language models to follow instructions: https://openai.com/index/instruction-following/ |
| RLHF overview (1.1) | Hugging Face, Illustrating RLHF: https://huggingface.co/blog/rlhf |
| About 40 screened contractors; ranked 4 to 9 answers per prompt (1.2) | Ouyang et al. 2022: https://arxiv.org/abs/2203.02155 |
| 800,000 step-level labels (PRM800K) (1.2) | Lightman et al. 2023, Let's Verify Step by Step: https://arxiv.org/abs/2305.20050; data https://github.com/openai/prm800k |
| Over one million human comparisons for Llama 2 (1.2) | Touvron et al. 2023: https://arxiv.org/abs/2307.09288 |
| Public preference records (1.2) | Anthropic HH-RLHF: https://github.com/anthropics/hh-rlhf |
| Everyday users vote on Chatbot Arena / LMArena (2.1) | Chiang et al. 2024: https://arxiv.org/abs/2403.04132 |
| RLHF-V: people mark and correct the wrong phrase (2.1) | Yu et al. 2023: https://arxiv.org/abs/2312.00849 |
| Pick-a-Pic: real users' image choices (2.1) | Kirstain et al. 2023: https://arxiv.org/abs/2305.01569 |
| 38,961 red-team attacks (2.2) | Ganguli et al. 2022: https://arxiv.org/abs/2209.07858 |
| AI feedback from written principles (2.2) | Bai et al. 2022, Constitutional AI: https://arxiv.org/abs/2212.08073 |
| AI feedback can match human feedback on some tasks (2.2) | Lee et al. 2023, RLAIF vs RLHF: https://arxiv.org/abs/2309.00267 |
| Wellbeing and rights callout (2.2) | Partnership on AI, Responsible Sourcing of Data Enrichment Services: https://partnershiponai.org/responsible-sourcing-considerations/ |
| People sometimes prefer flattering over correct answers (3.1) | Sharma et al. 2023, Towards Understanding Sycophancy in Language Models: https://arxiv.org/abs/2310.13548 (added; title-checked) |
| Rater biases and quality (3.1) | Lambert, RLHF Book: https://rlhfbook.com |

## Notes for the coordinator

- Image URLs use `{{COURSE_ART}}/hitl-basics-rlhf/<file>`; the importer rewrites the origin and adds `?v=<hash8>`.
- Cross-course links: `hitl-course:rlhf-fundamentals` (1.2, 3.1) and `hitl-course:hitl-basics-sft` (3.1).
- D1-1 is landscape with 4 boxes (A4 rule). The outline's side box "Before this, people wrote example answers (SFT)" moved into the image caption.
- Reading time (v2 §0.4 formula): 13.7 min; page estimates 2+3+3+2+2+2 = 14 = durationMinutes. Prose about 1,510 words.
- Validated with hitl-learning `validateCourseContentInput` (placeholder replaced by https://hitlschool.ai/course-art): valid, no errors.
- `previews/` holds PNG renders of every diagram at 295 px (375 px phone column) and 600/880 px (1440 desktop), plus two rough page mock-ups. They are not course assets; do not sync them.
