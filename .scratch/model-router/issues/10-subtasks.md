# 10: Sub-tasks via delegate

**What to build:** The second level of routing. The agent can call a `delegate` tool to hand a self-contained piece of work to a fresh context. The plugin rejects a spec missing any of: goal, relevant files, facts already established, constraints, done-when. The routing core decides the child's model and thinking level (sub-task start is a cold moment); the child inherits the parent's path floors and signal floors, and the spec text can only raise them. The child runs as a separate Pi process, one at a time, drawing on the shared rate budget; its final text returns to the parent, and its usage is added to the parent session's totals. Each sub-task writes a sub-task record (spec, decision, child usage).

**Blocked by:** 05, 08

**Status:** ready-for-agent

- [ ] Core test: a spec missing any required field is rejected with a message naming the field
- [ ] Core test: a child of a session under a path floor is decided at or above that floor, even if the spec says otherwise
- [ ] Core test: the child decision is made as a cold moment (no switch penalty)
- [ ] The parent's receipt and totals include the child's usage
- [ ] A second `delegate` call waits until the first child finishes
- [ ] Container check: one delegated sub-task completes and its sub-task record is in the trace
