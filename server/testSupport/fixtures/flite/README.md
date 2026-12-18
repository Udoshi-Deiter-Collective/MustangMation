# flite fixtures

Recorded with Debian bookworm `flite` 2.2-5 (`docker run --rm debian:bookworm`, `apt-get install flite`).

- `sentence.txt`: `flite -voice slt -t 'BNPL fees of $1,200 at 6% add up' -psdur -o out.wav` stdout. Last segment end 4.328 s (the WAV duration flite reports through -psdur).
- `token-1.txt` .. `token-8.txt`: the same command for each token in order: `BNPL`, `fees`, `of`, `$1,200`, `at`, `6%`, `add`, `up`.
- `sample-scene1.input.txt` / `sample-scene1.txt`: Topic 013 scene 1 voiceover from `src/data/sampleRun.ts`, run with `flite -voice slt -f sample-scene1.input.txt -psdur -o out.wav`. Last segment end 4.869 s.

Each file is `phone:endSec` pairs including `pau`. No WAVs are committed. Unit tests read these files and never run flite.
