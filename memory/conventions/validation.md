---
id: validation-conventions
title: Validation Conventions
type: convention
scope:
  - project
domains:
  - backend
  - validation
applies_to:
  - src/**/api/**
triggers:
  - schema validation
  - zod
priority: high
dependencies: []
workflow_stages:
  - plan
  - build
  - review
---

Validate untrusted input at system boundaries with the repository's shared schema
library. Keep validation errors actionable and avoid coercion that changes meaning
without an explicit product requirement. Parse once, then pass the typed result
through application logic.
