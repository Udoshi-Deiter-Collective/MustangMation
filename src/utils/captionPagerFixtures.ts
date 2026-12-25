import type { CaptionWord } from '../types/media';

export const TOPIC_016_LINE =
  "Those lingering chemtrails aren't secret sprays—they're pure ice. In a 2016 survey, 76 of 77 top atmospheric scientists found zero evidence of spraying. Above 26,000 feet, air is so cold that jet exhaust hits freezing air and turns into ice crystals—just like your breath on a winter morning, five miles up.";

export const PAGER_FIXTURES: { name: string; text: string }[] = [
  { name: 'topic-016', text: TOPIC_016_LINE },
  {
    name: 'honeybees',
    text: 'Stop. Look closely at the next bee you see. A single worker makes about one twelfth of a teaspoon of honey in her whole life. To fill one jar, a colony flies roughly 55,000 miles and visits two million flowers. That is more than twice around the planet… for one jar on your shelf.',
  },
  {
    name: 'moon-landing',
    text: 'In 1969, the computer that steered Apollo 11 had about 4 kilobytes of working memory. Dr. Margaret Hamilton led the team that wrote its software. When alarms flashed during the descent, the program dropped less important jobs and kept flying. The U.S. crew landed with about 25 seconds of fuel to spare.',
  },
  {
    name: 'sleep',
    text: 'Your brain does not switch off at night. During deep sleep, fluid rinses through it and clears out waste. Teenagers need 8 to 10 hours, yet 72.7% of U.S. high school students get less. Try this: put the phone across the room, dim the lights, and keep the same wake time—even on weekends.',
  },
  {
    name: 'old-prices',
    text: 'What did a day out cost in 1920? A movie ticket was about $0.15, and a loaf of bread was close to $0.12. A new bicycle could run $35, which was more than a week of pay for many workers. Old newspapers, e.g. the ads on the back page, show it all.',
  },
  {
    name: 'ocean',
    text: 'A museum guide once told our class, "We know the surface of Mars better than our own seafloor." She was right. Only about 26.1% of the ocean floor has been mapped in high detail. The deepest point is nearly 36,000 feet down. Pressure there is over 1,000 times what you feel now. Wild.',
  },
  {
    name: 'long-words',
    text: 'Doctors use electroencephalography to watch brain waves. Small sensors rest on your scalp and pick up tiny signals. The test is painless, it usually takes under an hour, and the results help explain seizures, sleep problems, and other conditions that are hard to see any other way.',
  },
];

/** Spreads the duration over whitespace tokens by letter count; for tests and estimated previews only. */
export function estimatedWords(text: string, durationSec: number): CaptionWord[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const weights = tokens.map((token) => Math.max(1, token.replace(/[^\p{L}\p{N}]/gu, '').length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let before = 0;
  return tokens.map((token, index) => {
    const start = (before / total) * durationSec;
    before += weights[index];
    return { text: token, start, end: (before / total) * durationSec };
  });
}
