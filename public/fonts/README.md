# Bundled fonts

The studio and renderer load fonts from this app. Each family is covered by the SIL Open Font License 1.1 in its matching LICENSE file.

| Family | Use | Source | Weights |
| --- | --- | --- | --- |
| DM Sans | Interface, guides, customer creative and timed captions | @fontsource/dm-sans 5.3.1 | 400 500 600 700 |
| Bricolage Grotesque | Interface headings, customer display type and video graphics | @fontsource/bricolage-grotesque 5.3.2 | 500 600 700 |
| JetBrains Mono | Code, figures and monospace creative | @fontsource/jetbrains-mono 5.3.1 | 400 500 600 700 |

The rendering families preserve measured layouts in existing video projects. Glyphs outside the bundled Latin sets use the browser or render host fallback. Check each locale before release. After changing a font, verify the same-origin browser test and both render engines.
