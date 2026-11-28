# Q250 Practice migration summary

- Source questions: 250
- Schema-valid private Editor drafts: 214
- Deferred for explicit contract work: 36
- Publication performed: no
- Production data changed: no
- Deterministic identity: content IDs and nested IDs derive from the stable legacy question ID
- Idempotency: identical input and timestamp produce byte-identical output; importing an existing ID is rejected by Editor draft repositories
- Conflict policy: never overwrite an existing Editor draft; review or import under an explicit independent identity
- Provenance: legacy ID is retained as the first metadata tag and in the deterministic identity derivation
