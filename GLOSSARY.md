# ¿Qué cocino con esto?

A web app that proposes recipes from the ingredients a person has at home, and adapts a chosen recipe through conversation. Terms are in English; the Spanish word used in the UI and the brief is given in parentheses.

## Language

### Cooking

**Ingredient List** *(lista de ingredientes)*:
The free-text list of ingredients a person types in, in no fixed format. Entered afresh each time; the app does not track stock over time.
_Avoid_: Pantry, Pantry List, inventory

**Recipe Card** *(ficha)*:
The structured form every recipe is shown in: name, estimated time, servings, ingredients with quantities, numbered steps and allergens.
_Avoid_: recipe JSON, result

**Have / Missing** *(lo que hay / lo que falta)*:
The split of a **Recipe Card**'s ingredients into those already in the **Ingredient List** and those the person would need to buy.
_Avoid_: available / unavailable, owned

**Adaptation** *(adaptación)*:
A change to a chosen recipe requested in conversation ("sin horno", "para 6 personas", "versión vegana") that produces a new **Recipe Card** replacing the previous one.
_Avoid_: edit, modification, variant

**Adaptation Chat** *(conversación)*:
The conversation about one chosen **Recipe Card**, made of the **Person**'s messages, the replies, and the **Adaptations** they produce. Choosing a recipe again starts a new one.
_Avoid_: session, thread, history

**Favourite** *(favorita)*:
A **Recipe Card** a **Person** has saved, kept as a snapshot of the card at the moment it was saved.
_Avoid_: bookmark, saved recipe

### People

**Person** *(persona)*:
Whoever uses the app from one browser, known only by an anonymous id; there are no accounts.
_Avoid_: user, account, session, visitor

**Usage Limit** *(límite de uso)*:
The most a **Person** may spend on model calls in one day, whichever **Model provider** answers, counted as estimated cost.
_Avoid_: quota, rate limit, credits

### Safety

**Allergen** *(alérgeno)*:
One of the 14 substances EU law requires food to declare (gluten, crustáceos, huevo, pescado, cacahuetes, soja, leche, frutos de cáscara, apio, mostaza, sésamo, sulfitos, altramuces, moluscos). The app checks no others.
_Avoid_: allergy (that is the person's condition, not the substance), trigger

**Allergy Profile** *(perfil de alergias)*:
The entries a person ticks from a fixed list: the 14 **Allergens** plus lactose intolerance, which is kept separate from milk allergy. Every **Recipe Card** must respect it. Free-text allergies are not part of it.
_Avoid_: dietary preferences, restrictions

**Allergen Check** *(comprobación de alérgenos)*:
The check, done in code, of a **Recipe Card** against the **Allergy Profile**. The card's **Allergens** are everything the model declares plus everything the app's own term list finds in the ingredient names. A card that conflicts is never shown.
_Avoid_: allergen filter, safety check

**Discarded Recipe** *(receta descartada)*:
A **Recipe Card** the **Allergen Check** rejected. A proposed card is dropped and counted in a notice. An **Adaptation** is refused, and the previous card stays.
_Avoid_: filtered recipe, blocked recipe

### Model

**AI Client** *(cliente de IA)*:
The single part of the app that talks to the **Model provider** (Claude or Groq), behind the app's own interface, so the model can be changed or replaced by a test double. The model judge used by the evals is not part of the app and does not go through it.
_Avoid_: LLM service, Claude wrapper

**Model provider** *(proveedor del modelo)*:
The company whose API runs a model the **AI Client** calls: Anthropic (Claude) or Groq. Each model belongs to one, so choosing a model chooses its provider.
_Avoid_: vendor, backend, API

**Eval Case** *(caso de evaluación)*:
One fixed, versioned input (**Ingredient List**, **Allergy Profile**, optionally an **Adaptation** request) with the criteria its output must meet, run against a real model.
_Avoid_: test case, fixture, sample

**Eval Run** *(ejecución de evals)*:
One execution of every **Eval Case**, each run several times, against one set of prompt versions and models, scored and compared with the **Baseline**.
_Avoid_: eval pass, test run, benchmark

**Baseline** *(referencia)*:
The **Eval Run** kept as the reference later runs are compared against. Only an Eval Run that passes the allergen gate can become one.
_Avoid_: golden run, snapshot, reference run
