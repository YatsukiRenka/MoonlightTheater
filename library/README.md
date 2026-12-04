# The official design library

`official.json` is the design library a new visitor starts with. `releases/` keeps earlier library builds, so a library that a user edited can be compared with the build it came from when a newer one is offered.

`profile.json` in the repository root is release 0.1.0 under its old address. Pages that still run older code fetch it; do not change or remove it.

## Releases

| Version | Schema | Changes |
| --- | --- | --- |
| 0.2.3 | 2 | Renames the three single-figure presentations and allows plain backgrounds, including no background instruction. |
| 0.2.2 | 2 | 25 rows, 384 pool entries, 105 palettes and eight presentations. Adds 23 footwear entries and 14 art styles (17 in all). |
| 0.2.1 | 2 | 25 rows, 361 pool entries, 105 palettes and eight presentations. Adds an unspecified entry to each drawn row, 28 hairstyles, barefoot, bare legs, nightgown and cool fair. Skin tones other than unspecified have weight 0. Pajama no longer forces legwear to none. Rules keep short twin tails off long hair and allow an unspecified avatar background. |
| 0.2.0 | 2 | 25 rows, 315 pool entries, 105 palettes and eight presentations. One entry describes one thing. Hair has separate length, texture, hairstyle, bangs and streak rows. Pose has view angle and action. Face shape, eye shape, skin tone and background each have their own rows. The file declares the rows, groups, prompt layout and compatibility rules. Palettes have hex values and outfit colours by role. Presentations set the framing for full-body, half-body and bust illustrations on white, a character avatar, full-body and half-body scene illustrations, and landscape and portrait posters. The background row supplies the backdrop from five plain options and 24 scenes. |
| 0.1.0 | 1 | First release: 17 rows fixed in the code, 12 palettes. |

0.2.0 and 0.2.1 are unpublished development builds. Their release files stay in the repository for local previews and are excluded from the deployed site.

## Format of schema 2

- `groups` and `rows`: the rows in the order of the studio table, each with its label, group, kind and place in the drawing order (`draw`).
- `pools`, `palettes`, `branches`, `styles`, `presentations`: the entries. `zh`, `en` and `ja` are prompt fragments. `{main}`, `{sub}` and `{accent}` in a fragment stand for the colour names of the chosen palette; `placeholders` gives the words used when the palette has none.
- `promptLayout`: paragraphs, sentences and parts of the prompt.
- `rules.compatibility`: "when row A holds one of these ids, row B must hold / must not hold these ids".
- `legacy`: where the entries of an earlier release went, so a character made with that release can be carried over.

A hair or eye colour is identified by its `zh` name, as in schema 1.

## Colour sources

73 palettes (`wada_*`) take their three outfit colours from Sanzo Wada's *A Dictionary of Color Combinations* (1930s), through the data set [mattdesl/dictionary-of-colour-combinations](https://github.com/mattdesl/dictionary-of-colour-combinations) (MIT, see `LICENSE-wada-data.txt`). The hex values are unchanged. The roles (main, secondary, accent), the colour names in three languages and the hair and eye colours were assigned with a language model and then checked: only combinations rated 4 or 5 of 5 for a character were kept, each passed a mechanical check, and the set was reviewed as a swatch sheet.
