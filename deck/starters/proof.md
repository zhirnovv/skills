# A failed message is sent again

**Holds.** Three sends to a server that fails twice now deliver the message. Before, it was lost.

```before
$ python3 demo.py
send  -> ConnectionError
lost: 1
```

```after
$ python3 demo.py
send  -> ConnectionError
again -> ConnectionError
again -> ok
lost: 0
```

## Check it yourself

Ask your agent to run `demo.py` on both commits. The change is in [send](../../mailer.py#send).

## Not covered

A server that accepts the message and then drops the connection. The message could arrive twice.
