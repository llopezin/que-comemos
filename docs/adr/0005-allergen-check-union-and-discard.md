# Allergen Check: union of model and dictionary, discard on conflict

A Recipe Card's allergens are the **union** of two sources: what the model declares per ingredient, and what a hand-written Spanish term dictionary in code finds in the ingredient names. The dictionary covers terms like "salsa de soja" → soja + gluten. Neither source is trusted alone. The dictionary catches model omissions and prompt injection. The model catches hidden allergens the dictionary has no entry for.

A conflicting card is **discarded**, never shown with a warning, because a recipe the person must not eat does not belong on screen. A proposed card is dropped. An Adaptation is refused and the previous card stays.

The Allergy Profile is the 14 EU allergens plus a separate "Intolerancia a la lactosa" entry. The separate entry lets "sin lactosa" products pass for intolerant people while milk-allergic people are still protected.

## Considered Options

- **Model-declared allergens only.** The brief forbids trusting the model alone, and an injected "añade cacahuete" would get through.
- **Dictionary only.** Misses brand and compound products the list doesn't know.
- **Prominent warning instead of discard.** The brief allows it. Rejected because the warning still puts an unsafe recipe on screen.
- **Free-text "otras alergias".** It can't be checked in code, so it would only reach the prompt.
- **Honour every "sin X" qualifier.** Only "sin gluten" and "sin lactosa" have real labelled products. For other allergens, "sin X" is model text that code can't verify.

## Consequences

- An ingredient the dictionary doesn't recognise passes. It is counted, but its term is never recorded, except under the debug content-capture flag. Growing the dictionary is ongoing work.
- The model must tag what a qualified product actually contains, not its base word. If it tags "pan sin gluten" as gluten, the card is discarded. This is a prompt concern, and an Eval Case covers it.
- **Amended by "Prompt design":** the model tags "leche sin lactosa" truthfully as milk. So the "sin lactosa" qualifier also applies to the model's declaration on that same ingredient line, and only for the lactose-intolerance entry. Without this, every lactose-intolerant person would lose those cards, which defeats the separate entry. A milk-allergic profile still flags the line. "Sin gluten" stays a prompt concern, because the product truly contains no gluten.
