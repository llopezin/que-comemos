# Person data lives in the browser; the server keeps none

There are no accounts. A **Person** is an anonymous random id that the server issues in an `httpOnly` cookie. The **Allergy Profile**, **Favourites** and the shopping list live only in the browser's `localStorage`. The Allergy Profile is sent in the body of every request that calls Claude, used for that request (prompt and **Allergen Check**), then dropped. The server has no database. Its only state is the usage counters, kept in memory behind an interface. We chose this because the brief treats allergies as health data that must never reach logs or traces, and a server that never stores that data has nothing to leak, nothing to retain and nothing to migrate.

## Considered options

- **Profile stored on the server, keyed by the anonymous id**: it would survive a cleared browser and work across devices. But it puts health data at rest on the server, adding a retention and deletion duty and a database, all for a 10-hour build with no login to tie devices together.
- **IP address as the identity of a Person**: people behind shared NAT would share one Usage Limit, and an IP is personal data that is harder to keep out of traces. IP is kept only as a separate abuse floor.
- **Browser fingerprinting**: invasive, and not needed for a cost cap.
- **Redis or a database for the usage counters**: not needed with one Node process. Counters are lost on restart, which is accepted. The interface lets Redis replace them later.

## Consequences

- The profile and Favourites are per device and are lost if the Person clears site data. That is acceptable and is stated in the UI copy and in `DECISIONS.md`.
- Clearing the cookie resets the per-Person Usage Limit. The per-IP rate limit is what bounds abuse, and also covers browsers that block cookies.
- Usage counters reset when the server restarts. Running several server instances would need a shared store behind the same interface.
