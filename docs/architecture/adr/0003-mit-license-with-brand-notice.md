# ADR 0003: MIT license with a brand NOTICE file

**Status:** Accepted

## Context

EKO is being built as an open-source audiophile music player. The question of
license carries real consequences for adoption and forking.

Candidate options considered:

| License | Summary |
|---|---|
| GPL v2 / v3 | Copyleft: any derivative must also be open. Chosen by VLC, Audacity. Maximises code sharing but restricts commercial derivatives. |
| LGPL | Copyleft for the library itself; application layer may be proprietary. Common for audio libraries. |
| MIT / Apache-2.0 | Permissive: anyone can fork, use commercially, keep changes private. Maximises adoption. |
| BSL / SSPL | Source-available with commercial use restrictions. Common in infrastructure; unusual for desktop apps. |
| Proprietary | Closed source. No community adoption. |

EKO's value is the engine's bit-perfect decisions, which are documented openly, and
the design language. A permissive license maximises adoption. The risk is a fork
shipping under the same name, which a NOTICE file addresses: it asserts ownership of the
EKO name and logo without adding copyleft obligations.

## Decision

License EKO under **MIT**. Include a `NOTICE` file in the repository root that:

- States EKO's authorship and the reactivepixels/EKO brand identity.
- Asserts that the EKO name, logotype, and visual design language are not covered
  by the MIT license and may not be used in derivatives without written permission.
- Is referenced from the MIT `LICENSE` file to make its inclusion a condition of
  distribution.

The code is free to use. The name and logo are not covered by the license.

## Consequences

**Positive:**
- Maximum adoption: anyone can use the engine, build integrations, contribute
  without copyleft obligations.
- Audiophile communities (which value open code and scrutinisable signal paths)
  will engage more readily with a permissive license.
- Contributors retain their standard expectations about code reuse.
- The NOTICE mechanism is widely understood and respected; brand confusion via
  deliberate misuse is a trademark matter separately from the license.

**Negative / trade-offs:**
- MIT does not prevent a fork from taking EKO's entire codebase, stripping the
  NOTICE, and shipping a competing player. Enforcement of the NOTICE requirement
  depends on the integrity of the ecosystem, not legal lock-in.
