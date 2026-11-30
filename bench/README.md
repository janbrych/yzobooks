# Recognition benchmark

Measures barcode and cover recognition on real catalog data from Knihovny.cz.
No ML: results are used to tune the heuristics in `src/lib/scanner.ts`, the
OCR preprocessing in `src/lib/imagePreprocessing.ts` and the decoding in
`src/lib/barcodeDecode.ts` and `src/lib/fastBarcode.ts`. Pick the set with
`DATASET=dataset2`. Everything downloaded or computed lands in `bench/data/`
(gitignored).

Datasets (each never repeats a book of the others):

| set | books | what |
| --- | --- | --- |
| `dataset` | 485 | 78 authors, mixed languages (the set the heuristics were first tuned on) |
| `dataset2` | 700 | other authors, mixed languages (held-out check) |
| `dataset3` | 640 | Czech editions only: Czech authors, school reading, children's books, popular translations |

    node bench/collect.mjs                                  # dataset.json + covers
    DATASET=dataset3 TARGET=1000 node bench/collect.mjs     # Czech-only set

Barcodes:

    MODE=live node bench/bench-barcodes.mjs   # live|photo|legacy, --no-lookup, --variants=a,b; DATASET=…
    N=40 NEG=80 node bench/blur-exp.mjs       # blurred codes: ZXing vs the out-of-focus reader, + false positives on covers
    node bench/bench-fastscan.mjs             # ISBN mode: guide crop, ZXing-C++ (WASM) vs ZXing-js

Cover photos:

    node bench/photo-quality.mjs              # calibrates the dark/blurry checks on cover photos

Covers (OCR is cached per pass, so recognition changes re-run in minutes):

    node bench/ocr-passes.mjs scan --passes=a,b          # OCR every cover with each preprocessing pass → data/ocrx-*.json
    node bench/resolve-passes.mjs scan --passes=a,b,c    # the app's flow: pass by pass, stop at the first confident match
    node bench/explain.mjs scan --passes=a,b --show=retrieval   # where books are lost: retrieval, scoring or ranking
    node bench/tune.mjs scan                             # result after 1, 2, … passes, for:
    node bench/stop-rules.mjs tune-scan.json             # which confidence threshold to use

`same-book.mjs` decides whether a recognized record is the dataset's book
(series/volume order differs between catalog records; a different volume or
a same-titled book by another author does not count). It is strict: another
language's edition ("Vyhnanie Gerty Schnirch"), a catalog typo or a feminine
surname ("Woolfová" vs "Woolf") counts as wrong too.

`resolve-passes.mjs` also reports `likelyRight` / `likelyWrong`: covers with
no confident answer where the app still prefills the form with its best guess
(score ≥ 20, `LIKELY_SCORE` in `CameraModal.tsx`) and asks the user to check.

Old single-shot scripts: `ocr.mjs` / `resolve.mjs` (two or four fixed
passes, `PREP=multi` / `--prep=multi` for the app's passes), `exp.mjs`,
`shots.mjs` (the simulated photos used by all of them); `frames.mjs` renders
the barcode frames.

Barcodes are rendered EAN-13 codes in synthetic camera frames; "photo" covers
are catalog covers composited on a table with tilt, light and JPEG. Neither is
a real phone camera. Be gentle with the catalog: `BENCH_PARALLEL` (default 8)
caps concurrent requests; fuzzy queries over all fields take it 10+ s each.
