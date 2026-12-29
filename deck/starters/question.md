# How long should Relay retry a failed delivery?

Reporting can lag behind checkout, but a long outage can fill the queue. We need a stopping rule before expanding the pilot.

## Options

| Policy | Benefit | Cost |
| --- | --- | --- |
| Stop after eight attempts | Bounds worker time per event | A prolonged outage needs manual replay |
| Retry for 24 hours | Recovers from overnight outages | Old events compete with new orders |
| Keep retrying | Requires less intervention | A bad event can consume capacity indefinitely |

## Recommendation

Stop after eight attempts and park the event for replay. Keep the event ID so a replay cannot duplicate a delivery.
