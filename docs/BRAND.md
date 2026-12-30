# Verio identity: Tangerine

A folded V in one bright orange, on charcoal. Product photography does most of the talking; orange marks the main action.

## Logo

| Use | File in `public/brand/` |
| --- | --- |
| On white or light backgrounds | `logo.svg` |
| On charcoal or dark backgrounds | `logo-white.svg` |
| App icon, sidebar, avatar | `mark.svg`, `icon-32.png`, `icon-192.png`, `icon-512.png` |
| Icons the platform rounds itself | `mark-square.svg`, `icon-180.png` |
| V without a tile | `mark-plain.svg` |
| One-colour print or engraving | `mark-mono-black.svg`, `mark-mono-white.svg` |
| Name alone | `wordmark.svg`, `wordmark-white.svg` |
| Link previews | `social.png` |

- The web app is called Verio Forge, and the logo, wordmark and link preview say so. The project, repository and runtime names stay Verio.
- The name is drawn as outlines, so it needs no font: DM Sans Bold at 40 units, with -2.2 letter spacing. Use the logo files instead of typing "Verio Forge" beside the mark.
- Leave clear space of a quarter of the mark's height. Keep the mark at 16 px or larger, and the full logo at 20 px high or larger.
- Do not stretch or tilt the V, remove its fold, add shadows or gradients, or recolour it outside the palette.

## Colour

| Name | Hex | Role |
| --- | --- | --- |
| Tangerine | `#ff794a` | The V; main action (`#ff7748` in the light theme) |
| Charcoal | `#151517` | Logo tile; dark backgrounds |
| Rust | `#9f340e` | Links and small orange text on light backgrounds |
| White | `#ffffff` | Panels; text on charcoal |

Do not use tangerine for text on white, and do not put white text on tangerine: the contrast is too low. Buttons use dark text, `#231309`. Theme values live in `src/brand/verio.css`; `src/utils/brandTokens.test.ts` checks their contrast against WCAG AA.

## Type

Bricolage Grotesque for headings, DM Sans for everything else, JetBrains Mono for code. All are self-hosted under the SIL Open Font License. The logo uses DM Sans Bold, drawn as outlines.

## Scope

This is Verio's own brand. A customer's ads use the customer's brand kit, and Verio's colours and mark must not appear in them unless the customer turns the Verio emblem on.
