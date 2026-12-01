# Self-hosted fonts

These fonts are subsets of the variable fonts in the Google Fonts repository. The Noto Serif SC subsets are covered by `OFL-NotoSerifSC.txt`. The upright and italic Cormorant Garamond subsets are covered by `OFL-CormorantGaramond.txt`.

- Noto Serif SC comes from `google/fonts/ofl/notoserifsc/NotoSerifSC[wght].ttf`.
- Cormorant Garamond comes from `google/fonts/ofl/cormorantgaramond/CormorantGaramond[wght].ttf`.
- Cormorant Garamond italic comes from `google/fonts/ofl/cormorantgaramond/CormorantGaramond-Italic[wght].ttf`.

- Noto Serif SC text subset comes from the same variable font, with `wght` limited to 400–900.

All fonts are licensed under the SIL Open Font License 1.1. The accompanying `OFL-NotoSerifSC.txt` and `OFL-CormorantGaramond.txt` files contain the license texts.

## Character coverage

`cormorant.woff2` and `cormorant-italic.woff2` are subset from their respective upright and italic faces with `wght` limited to 400–600. The Unicode input for both subsets is ASCII U+0020–U+007E plus `º`, `ª`, `·`, `æ`, `Æ`, `œ`, `é`, `è`, `–`, `—`, `‘`, `’`, `“`, `”`, `…`, and `№`.

`noto-serif-sc-text.woff2` is the Noto Serif SC reading face, with `wght` limited to 400–900. It contains the CJK ideographs, CJK punctuation and full-width forms used by the UI, plus all kana (U+3040–30FF) and digits. Rebuild this subset whenever UI strings change. Collect current characters from `index.html`, `privacy.html`, `terms.html`, `profile.json`, `library/official.json`, `src/ui/i18n-dict.mjs`, every non-test `.mjs` file, and every `.css` file into `chars.txt`, then run:

```sh
python -m fontTools.varLib.instancer "NotoSerifSC[wght].ttf" wght=400:900 -o limited.ttf
python -m fontTools.subset limited.ttf --text-file=chars.txt --unicodes="U+0030-0039,U+00B7,U+3000-303F,U+3040-30FF,U+FF01-FF5E" --layout-features='*' --flavor=woff2 --output-file=noto-serif-sc-text.woff2
```

Characters outside the subsets fall back to the next serif in the CSS font stack.
