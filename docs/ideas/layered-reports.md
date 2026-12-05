# Layered analysis reports (idea, not started)

Reports should let a reader move between levels of detail: a short conclusion
at the top, with each claim expandable into the evidence, methods and numbers
behind it.

## Principles

- **Recursive refinement.** Every abstract unit can be broken into finer units.
- **Semantic preservation.** Expanding a unit keeps its original meaning and conclusion.
- **Contextual substitutability.** Swapping a unit for a more or less detailed
  version does not break the surrounding narrative.
- **Independent granularity.** Different parts of a report can be shown at
  different levels at the same time.
- **Composability.** Smaller units combine into a coherent higher-level explanation.
- **Dependency integrity.** Collapsing a unit never hides information that other
  visible units need to be understood.
