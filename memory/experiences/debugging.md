---
id: debugging-workflow
title: Debugging Workflow
type: experience
scope:
  - project
domains:
  - debugging
  - reliability
triggers:
  - regression
  - intermittent failure
priority: normal
dependencies: []
workflow_stages:
  - build
  - fix
---

Reproduce the observed behavior before changing code. Narrow the failing layer,
inspect the relevant state transition, and preserve the original error details
in diagnostics. Add a regression test that fails before the fix.
