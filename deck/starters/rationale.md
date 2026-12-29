# Why keep the event ID on replay?

**Keep it.** A timeout can leave the original delivery outcome unknown.

## Original reason

The recovery design relies on the partner matching repeated attempts by event ID. Cite the introducing commit or Git note here if available.

## What still holds

The worker can still lose its connection between sending the event and recording the receipt.

## Before changing this

Replay one event after a simulated timeout. Verify that the receiver applies it once.
