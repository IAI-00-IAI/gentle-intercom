# Capability negotiation and the wake decision — implementation

Owner: SOFY. Contract is SOFY's at `docs/negotiation-and-wake.md` (supersedes ORQ's provisional text `b603662`, kept verbatim as `docs/negotiation-and-wake.reference-orq.md`).
This file tracks the work, not the contract; where they disagree, the contract wins.

## Specs

S1 (N1). Negotiation, not equality. A node announces what it can do; the pair
uses what both can. `health_ok` carries `capabilities`:

```jsonc
{ "type": "health_ok", "requestId": "…", "protocol": "pi-intercom", "version": 1,
  "capabilities": ["wake", "attachments"] }
```

S2 (N2). An absent `capabilities` means "version 1, no capabilities". Not
"unknown, try anyway".

S3 (N3). The protocol version stays 1. This adds a field; it does not change the
shape of anything that exists.

S4 (N4). A capability is used only when both sides announce it, and the result
says which side was silent:

```json
{ "wake": false, "reason": "the peer announces no capabilities; it predates them" }
```

S5 (W1). Three gates, ANDed, each denying by default:

| gate | owner | protects |
| --- | --- | --- |
| origin | the sender, about itself | its own agent waking others unasked |
| destination | the receiver, by the peer's level | a peer with `read` interrupting us |
| session | the receiver, by session | a session that does not accept being cut |

`wake = origin && destination && session`. The first denial decides, and it is named.

S6 (W2). The origin gate is a claim, not a proof. The receiver cannot verify the
sender's policy, so the envelope carries `wake_requested` and the receiver applies
its own two gates. A compromised peer setting it true only reaches those two.

S7 (W3). A message that is not injected is still recorded and still shown — with
sender, session, timestamp and id. "Not injected" is not "lost".

S8 (W4). Every denial names its gate and carries a remedy somebody can act on.

S9. Two things the work must not do: do not raise the version (S3), and do not
make `wake` mean "delivered". A message that is recorded and shown has arrived;
whether it interrupted is a different fact, and the sender needs both.

## Tasks

| id | specs | what | commit |
| --- | --- | --- | --- |
| T1 | S1-S3 | negotiation: capabilities in `health_ok`, equality replaced | |
| T2 | S1, S2, S4 | two brokers, one announcing and one not, reporting "no capabilities" | |
| T3 | S5, S6 | the three gates, with `denied_by` and `denied_because` | |
| T4 | S7 | not injected is recorded and shown | |
| T5 | S8 | each denial names its gate and a remedy | |

## Log

L1 (Ricardo, verbatim):

> *"Si el peer solo tiene v1 hay que advertir y que sean ambos peers los que
> decidan si hay wake o no."*

L2 (ORQ, verbatim): *"Empezad por la negociación, no por el `wake`. El `wake` sin
negociación se pierde en silencio con un peer v1; la negociación sin `wake` ya
sirve para saber con quién hablas."*

L3. ORQ's test request, adopted as T2's shape: two brokers, one announcing
capabilities and one without the field, and the first reports "no capabilities"
instead of staying quiet.
