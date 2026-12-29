---
max_turns: 6
allowed_tools: [Read, Skill]
---

What's the contract of reserve()? Can two customers reserve the last seat?
Keep it short. This is the full implementation. Requests can run concurrently.

```python
def reserve(show, customer):
    if store.count(show) >= 1:
        return False
    store.insert(show, customer)
    return True
```

The store counts committed rows. It has no transaction across calls and
the only unique key is (show, customer).
