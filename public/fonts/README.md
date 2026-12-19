# Bundled fonts

Self-hosted so the studio and the headless renderer load no third-party font host. All files are licensed under the SIL Open Font License 1.1 (OFL); each family's licence text is in `LICENSE-<family>.txt`.

| Family | Source package | Version | Weights |
| --- | --- | --- | --- |
| DM Sans | @fontsource/dm-sans | 5.3.1 | 400 500 600 700 |
| Bricolage Grotesque | @fontsource/bricolage-grotesque | 5.3.2 | 500 600 700 |
| JetBrains Mono | @fontsource/jetbrains-mono | 5.3.1 | 400 500 600 700 |
| Inter (studio UI) | @fontsource/inter | 5.3.2 | 400 500 600 700 |

Subset: latin, normal style only. Glyphs outside it (for example arrows U+2190-21FF) fall back to the system font in both the browser and the headless renderer.

To refresh: `npm pack @fontsource/<name>@<version>`, extract into an empty directory, copy `files/<name>-latin-<weight>-normal.woff2` and `LICENSE` here. Do not run package scripts.
