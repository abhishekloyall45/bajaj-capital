# Bajaj Capital — Website Redesign

A complete redevelop and redesign of [bajajcapital.com](https://bajajcapital.com) — a three-page, dependency-free static site built with plain HTML and CSS.

## Pages

| File | Contents |
|---|---|
| `index.html` | Homepage — hero with animated "ledger" of key figures, product grid, six-decades timeline, leadership quotes, app download band |
| `about.html` | Our Story — mission & vision, sticky-decade milestone timeline (1964 → today), leadership, ENRICH values |
| `invest.html` | Products & tools — mutual funds, insurance, fixed income, NPS, global markets, plus working SIP / Lumpsum / Retirement calculators and a validated lead form |

## Design

- **Palette**: deep navy ink on warm paper, Bajaj maroon anchor, ledger gold and growth green accents
- **Type**: Fraunces (display) + Inter (UI), with system fallbacks
- **Signature element**: "The ledger" card — double-ruled, dashed rows, count-up animation
- Responsive down to mobile, keyboard focus styles, `prefers-reduced-motion` respected

## Run

No build step. Either open `index.html` directly, or serve locally:

```
python -m http.server 8000
```

then visit http://127.0.0.1:8000

## Notes

- Product links point to Bajaj Capital's live subdomains (mf, fd, nps, bonds, insurance).
- Calculators are illustrative only; returns are assumed constant.
