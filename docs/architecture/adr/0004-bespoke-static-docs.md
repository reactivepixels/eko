# ADR 0004: Docs site: bespoke static HTML (Astro Starlight tried, then dropped)

**Status:** Accepted (supersedes the initial "use Astro Starlight" decision)

## Context

EKO's documentation and marketing site has a hard constraint: the design is part of
the product. The neumorphic Braun aesthetic (Porcelain and Graphite themes, accent
orange `#ef6a1e`, dual soft-shadow tokens, the "precision instrument" feel) must
carry into the site. A site that looks like a generic doc template undermines the
whole signal. The directive was explicit: no compromise on the existing design.

I first chose Astro Starlight, planning to reach the neumorphic look by overriding
Starlight's CSS custom properties. That decision included an escape hatch: if the
framework constrains the design, drop to plain Astro or my own layout, because design
wins.

## What actually happened

Starlight was implemented and themed with a token-override stylesheet. The result was
"EKO-coloured Starlight", not EKO. Starlight's layout, chrome, typography and
component shapes are generic, and swapping color and font variables does not make them
neumorphic. Matching the design would have meant fighting or forking the framework's
components, so the escape hatch was triggered.

## Decision

Drop Starlight. Ship the docs and marketing site as plain static HTML built directly on
the app's design system (`neu.css` tokens, inline, no framework). It has a landing page,
a documentation page with a neumorphic sidebar, scroll-spy and themed code blocks, and an
embeddable player page.

No build step, no dependencies, no framework chrome. The design is pixel-matched to the
app.

## Consequences

**Positive:**
- Zero design compromise: the site is the app's design language.
- No build, no dependency churn, no framework upgrade risk. It deploys to any static
  host.
- Easy to keep in step with the app's `neu.css` tokens.

**Negative / trade-offs:**
- I hand-roll what Starlight gave for free: nav, the active-section scroll-spy (about 10
  lines of vanilla JS) and search. Search is not implemented. That is acceptable at this
  size, and Pagefind is the obvious static add-on if the docs grow.
- Multi-page routing is manual (plain files and relative links) rather than
  framework-managed.
- Content lives in HTML, not Markdown or MDX, which is slightly less convenient to edit.

## Lesson

For a product where design is the value proposition, reach for "framework plus theme"
only if the framework's structure, not just its colors, already fits. When in doubt,
build the bespoke thing.

## Update (2026-12)

The site is no longer part of this repository. It lives in a separate repository and is
published at reactivepixels.com/eko. The decision above still describes how it is built.
