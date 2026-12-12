---
id: server-actions
title: Server Action Architecture
type: architecture
scope:
  - project
domains:
  - backend
  - validation
  - server-actions
applies_to:
  - src/features/**/api/**
triggers:
  - server action
  - action result
excludes:
  - client-side form validation
priority: high
dependencies:
  - validation-conventions
workflow_stages:
  - plan
  - build
  - review
---

Keep server actions at the feature boundary. Validate incoming data before
calling business logic, return the application's established result shape, and
keep persistence details out of UI components. Add focused tests for invalid
input and expected side effects.
