# Verio identity: Any Frame

One V that fills whatever frame it is given: tall, square or wide. It shows what Verio does, which is take one idea to every placement.

## Logo

| Use | File in `public/brand/` |
| --- | --- |
| On white or light backgrounds | `logo.svg` |
| On ink or dark backgrounds | `logo-white.svg` |
| On cobalt | `logo-on-cobalt.svg` |
| App icon, sidebar, avatar | `mark.svg`, `icon-32.png`, `icon-180.png`, `icon-192.png`, `icon-512.png` |
| Vertical and widescreen marks | `mark-tall.svg`, `mark-wide.svg` |
| One-colour print or engraving | `mark-mono-black.svg`, `mark-mono-white.svg` |
| Name alone | `wordmark.svg`, `wordmark-white.svg` |
| Link previews | `social.png` |

- The name is drawn as outlines, so it needs no font. Use the logo files instead of typing "Verio" beside the mark.
- For any other shape, draw the V with `frameMarkPath(width, height)` from `src/utils/frameMark.ts`. Never stretch a finished file.
- Leave clear space of a quarter of the mark's height. Keep the mark at 16 px or larger, and the full logo at 20 px high or larger.
- Do not round the frame, tilt the V, add shadows or gradients, or recolour it outside the palette.

## Colour

| Name | Hex | Role |
| --- | --- | --- |
| Cobalt | `#1f3bff` | Main brand field; main action in the light theme |
| Blush | `#ffb9d4` | The V; main action in the dark theme |
| Ink | `#0d1130` | Text; dark backgrounds |
| White | `#ffffff` | Panels; text on cobalt and ink |

Do not put cobalt text or buttons on ink: the contrast is too low. Do not put white text on blush. Theme values live in `src/brand/verio.css`; `src/utils/frameMark.test.ts` checks their contrast against WCAG AA.

## Type

Archivo throughout, self-hosted as one variable file under the SIL Open Font License. Large headings use width 112% and weight 750; the logo uses width 118% and weight 850. Body text uses the normal width at 400 to 600. JetBrains Mono stays for code.

## Scope

This is Verio's own brand. A customer's ads use the customer's brand kit, and Verio's colours, fonts and mark must not appear in them unless the customer turns the Verio emblem on. Product photography leads; Verio's colours frame it.
