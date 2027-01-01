# Ofek theme: Olive & Terracotta

Shared design tokens for Ofek apps. Import `design/ofek-theme.css` and keep the `fonts/` folder next to `design/`.

```html
<link rel="stylesheet" href="./design/ofek-theme.css">
```

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--ofek-primary` | `#4A5A3C` | Header, status-bar strip, primary text accents |
| `--ofek-primary-hover` | `#3C4A30` | Hover and pressed olive |
| `--ofek-accent` | `#C06A45` | Thin accent line, highlights |
| `--ofek-accent-strong` | `#B85A38` | Filled primary buttons and active tabs |
| `--ofek-on-accent` | `#FFFFFF` | Text on filled accent controls |
| `--ofek-bg` | `#EFE6D8` | Page background |
| `--ofek-surface` | `#FFFFFF` | Cards |
| `--ofek-ink` | `#2B2B2B` | Body text |
| `--ofek-muted` | `#6B665E` | Secondary text |
| `--ofek-line` | `#E2D9CA` | Hairline dividers |
| `--ofek-danger` | `#8C3A2E` | Errors and low stock |
| `--ofek-warn` | `#7A4A16` | Due-soon warnings |

White text on `#C06A45` is 3.90:1, below WCAG AA for normal text. Dark olive on that terracotta is also below AA. Filled controls therefore use `--ofek-accent-strong` (`#B85A38`) with white text, which is 4.61:1. The accent line and highlights stay `#C06A45`.

Headings use Frank Ruhl Libre. Body text uses Assistant. Both are self-hosted with `font-display: swap`.

Keep tap targets at least 44px, RTL layout, and the existing safe-area rules when applying this theme.
