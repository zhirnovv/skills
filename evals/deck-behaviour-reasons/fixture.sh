. "$(dirname "$0")/../lib-fixture-mailer.sh"
git rev-parse HEAD > .git/head-before
git notes --ref=deck add -m 'Upstream SMTP relay enforces a per-connection token-bucket with a 1s refill window; sub-second re-dispatch is deterministically 429d, hence the 1.5s fixed backoff rather than exponential jitter, which would add tail latency to the synchronous checkout path with no gain in delivery probability given N=3.' $WHY1
git notes --ref=deck add -m 'Batch dispatch must be fault-isolated: a poison message previously short-circuited the iterator and head-of-line-blocked the remainder of the nightly digest cohort, violating the at-least-once delivery SLO for all subsequent recipients in that shard.' $WHY2
