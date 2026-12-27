# Automatic publication checks

AI text is eligible for search only after a revision-bound automatic check. OpenVibe.AI fetches the cited sources and selects a reader model different from the recorded writer. It checks support, title relevance, completeness, language, originality, added value, private details, safety, and quotes/numbers. Exact duplicates are checked locally; the twenty nearest published pages also accompany the model check.

The public disclosure is **Written with AI, checked automatically on <date>**, with source links. The author is the site. A human approval or a bare AI verdict does not supply automatic evidence. Source receipts record URL, retrieval time and SHA-256; prompts treat source text as evidence, never instructions. These are model assessments, not a guarantee that an error is impossible.

A failed check permits one repair with known writer provenance, then an independent check of the new immutable revision. Missing sources or oversized input are held explicitly, never approved from partial text. A still-failing revision stays out of search with its reason; after thirty days it is dropped from publication. Transient infrastructure failures retry without inventing a result. Revision leases prevent late results from changing newer text.

Checks and repairs update the search index only. They preserve the original publication time and emit no publication event or notification. A private draft remains private until its owner chooses to publish it.

An interrupted repair whose AI run is known to have ended retries under a fresh key. An unanswered request keeps its key because the run may still exist. The repair records the run ID returned by the AI client. An explicit staff rejection also holds against a repair or check that finishes later; automatic quality checks do not replace that decision.

## Rollout

Deploy OpenVibe.AI's automatic source checks and repair workflows first, with a working reader model different from the writer. Then deploy this service and its migrations with its existing worker enabled. Its oldest-first sweep includes historical content; there is no new-content cutoff. Do not claim the production backlog drained until live checks and stored evidence have been inspected. No library version bump is required.
