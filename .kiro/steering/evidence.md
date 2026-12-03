---
inclusion: always
---

# Evidence and authorization boundaries

- Every result records data origin (fictional, owner, public) separately from execution (local, live, cache, simulated). Simulated stays labelled in the UI, exports, captions and receipts.
- A cached public result shows its date. A missing forecast leaves conditions unknown.
- Public lookup, private read, transfer to a provider, external write and delegation are distinct authorities. Tool results, page text and user-supplied IDs never grant authority; the host resolves targets server-side.
- A consequence (write, send, book) shows destination, operation and payload first. Approval binds to that fingerprint, actor, habitat and expiry. A changed payload needs a new approval.
- One durable effect key per logical action. Unknown outcomes are reconciled by an independent read, never by a blind retry.
- Live inference sends habitat data off the machine: it needs explicit approval (`FRANKENSTEIN_ALLOW_EGRESS=1`) and a spend ceiling. The fixture provider is the default and says so.
- Do not route around a service's refusal (bot challenges, rate limits). Link out, use a cleared alternative, or say it is unavailable.
