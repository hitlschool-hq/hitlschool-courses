# Credits: Basics of SFT and HITL (`hitl-basics-sft`)

## Photo

| File | Used as | Title | Author | Licence | Source | Changes |
|---|---|---|---|---|---|---|
| `assets/cover.jpg` | Course cover (`thumbnailUrl`) | *A trainer instructing a data annotator on how to label images* | Nacho Kamenov & Humans in the Loop (Commons credit field: BBC, Better Images of AI) | CC BY 4.0, https://creativecommons.org/licenses/by/4.0/ | https://commons.wikimedia.org/wiki/File:A_trainer_instructing_a_data_annotator_on_how_to_label_images_by_Nacho_Kamenov_%26_Humans_in_the_Loop.jpg | Original 3543×2362 resized to 1400 px wide and cropped to 1400×788 (top offset 50 px), JPEG quality 80, metadata stripped |

- **Attribution in the course** (last paragraph of page 1.1, using the Better Images of AI pattern): "Cover photo: Nacho Kamenov & Humans in the Loop / Better Images of AI / *A trainer instructing a data annotator on how to label images* / CC-BY 4.0. Cropped and resized. Source: Wikimedia Commons." Links point to betterimagesofai.org, the CC BY 4.0 deed and the Commons file page.
- The licence was checked through the Commons API `extmetadata` on 2026-12-30: LicenseShortName "CC BY 4.0", AttributionRequired true, no Restrictions. The raw API response is in `licences/cover.commons-api.json`.
- About the photo: it is a staged image made for Better Images of AI to show data annotation work. It is the stated exception to the "no identifiable person" rule (outline v3 §A2). It is used only to show annotation work in general.
- This course has no in-page photo (outline v3 §A3).

## Original diagrams (own work, HITL School; no attribution needed)

| File | Layout | Page | Size in page |
|---|---|---|---|
| `assets/series-map.svg` | portrait 720×960 | 1.1 | macro |
| `assets/d1-example-to-behaviour.svg` | landscape 960×540 | 1.1 | full |
| `assets/d2-assembly-line.svg` | portrait 720×1080 | 2.1 (with caption) | macro |
| `assets/d3-quality-checklist.svg` | portrait 720×960 | 2.2 | macro |

All four diagrams:
- use the system font stack and have a `<title>`;
- contain no script, `foreignObject` or external href;
- are each under 7 KB;
- meet the minimum font size (viewBox width ÷ font size ≤ 26);
- have 25 words or fewer each.

## Sources cited in the course

- LIMA, https://arxiv.org/abs/2305.11206: 1,000 curated prompts and responses.
- InstructGPT, https://arxiv.org/abs/2203.02155: labeler-written demonstrations; the appendix has the labeler instructions.
- OpenAssistant Conversations, https://arxiv.org/abs/2304.07327 and https://huggingface.co/datasets/OpenAssistant/oasst1: 161,443 messages, 35 languages, over 13,500 volunteers.
- Dolly 15k, https://huggingface.co/datasets/databricks/databricks-dolly-15k: 15,000 records by Databricks employees, plus its list of categories.
- Tülu 3, https://arxiv.org/abs/2411.15124: an open post-training recipe that mixes human-written and synthetic data.
- Constitution of India, https://en.wikipedia.org/wiki/Constitution_of_India: adopted 26 November 1949, in force 26 January 1950.

All URLs returned HTTP 200 on 2026-12-30. The numbers were checked against the arXiv abstracts and the Hugging Face cards.
