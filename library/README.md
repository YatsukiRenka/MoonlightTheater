# The official design library

`official.json` is the design library a new visitor starts with. `releases/` keeps every earlier release, so a library that a user edited can be compared with the release it came from when a newer one is offered.

`profile.json` in the repository root is release 0.1.0 under its old address. Pages that still run older code fetch it; do not change or remove it.

## Releases

| Version | Schema | Changes |
| --- | --- | --- |
| 0.2.0 | 2 | One entry describes one thing. Hair is four rows (length, texture, hairstyle, bangs), pose is two (view angle, action), face shape and eye shape are separate, and streaks are a row of their own. Rows, their groups, the prompt layout and the compatibility rules are declared in the file. 85 palettes with hex values and outfit colours by role; two more presentations. |
| 0.1.0 | 1 | First release: 17 rows fixed in the code, 12 palettes. |

## Format of schema 2

- `groups` and `rows`: the rows in the order of the studio table, each with its label, group, kind and place in the drawing order (`draw`).
- `pools`, `palettes`, `branches`, `styles`, `presentations`: the entries. `zh`, `en` and `ja` are prompt fragments. `{main}`, `{sub}` and `{accent}` in a fragment stand for the colour names of the chosen palette; `placeholders` gives the words used when the palette has none.
- `promptLayout`: paragraphs, sentences and parts of the prompt.
- `rules.compatibility`: "when row A holds one of these ids, row B must hold / must not hold these ids".
- `legacy`: where the entries of an earlier release went, so a character made with that release can be carried over.

A hair or eye colour is identified by its `zh` name, as in schema 1.

## Colour sources

73 palettes (`wada_*`) take their three outfit colours from Sanzo Wada's *A Dictionary of Color Combinations* (1930s), through the data set [mattdesl/dictionary-of-colour-combinations](https://github.com/mattdesl/dictionary-of-colour-combinations) (MIT, see `LICENSE-wada-data.txt`). The hex values are unchanged. The roles (main, secondary, accent), the colour names in three languages and the hair and eye colours were assigned with a language model and then checked: only combinations rated 4 or 5 of 5 for a character were kept, each passed a mechanical check, and the set was reviewed as a swatch sheet.
