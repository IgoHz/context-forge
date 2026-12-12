---
id: review-workflow
title: Review Workflow
type: workflow
scope:
  - project
domains:
  - testing
  - review
triggers:
  - review
  - pull request
priority: normal
dependencies: []
workflow_stages:
  - review
  - fix
---

Review the changed behavior and its callers, then run the narrowest relevant
tests and type checks. Report concrete regressions with file and line references.
Do not broaden a focused change to unrelated cleanup.
