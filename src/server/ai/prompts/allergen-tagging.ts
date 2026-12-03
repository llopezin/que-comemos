// The allergen-tagging rules shared by every prompt that writes a Recipe Card
// (recipes, adaptation). A change here changes both prompts' hashes: bump both.

/** How the model declares the allergens of each ingredient line, hidden carriers included. */
export const ALLERGEN_TAGGING = `For every ingredient line, declare the allergens the actual product contains, using only these ids: gluten, crustaceans, eggs, fish, peanuts, soy, milk, tree_nuts, celery, mustard, sesame, sulphites, lupin, molluscs. Tag truthfully, whatever the profile says:
- A qualified product is tagged by what it really contains: «pan sin gluten» gets no gluten; «leche sin lactosa» is still milk, so tag it milk.
- Name hidden carriers: salsa de soja contains soy and gluten; pesto contains tree_nuts and milk; mayonesa contains eggs; seitán is gluten; most caldos in pastilla contain celery and often gluten; embutidos such as chorizo or salchichón can contain milk, soy or sulphites; vino and vinagre de vino contain sulphites.
- With gluten in the profile, never write bare «salsa de soja»: write «salsa de soja sin gluten» or «tamari», and tag it soy only.
- A line with no allergens gets an empty list.`;
