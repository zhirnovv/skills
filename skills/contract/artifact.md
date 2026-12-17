# Event delivery contract

The dispatcher can send the same event twice. A receiver that applies every delivery will duplicate work.

| Kind | Rule | Enforcement | Failure |
| --- | --- | --- | --- |
| Guarantee | Event IDs are unique in the outbox | Primary key | Duplicate insert fails |
| Assumption | Receivers deduplicate by ID | Partner convention | Side effects can repeat |

## Check the boundary

Stop the worker after a successful send and before the local receipt commits. Restart it and count how many times the receiver applies the event.
