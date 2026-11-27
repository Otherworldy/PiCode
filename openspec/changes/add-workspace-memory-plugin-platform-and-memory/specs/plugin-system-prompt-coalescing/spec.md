# Spec Delta

## Purpose

Ensures multiple Pi extensions and session modes can contribute named system prompt sections safely without overwriting one another, while folding dynamic prompt sections into a single head system message so providers that drop mid-conversation system messages still receive them.

## ADDED Requirements

### Requirement: Host coalesces named plugin prompt sections at the end of before_agent_start
The session runtime SHALL run a built-in coalescing handler after all package `piExtensions` and built-in mode prompt handlers during `before_agent_start`. When any dynamic plugin or mode section is present in `event.systemPromptOptions.sections`, the host SHALL render the combined system prompt into `event.systemPromptOptions.forceSystemPrompt` so every provider receives a single head system message.

#### Scenario: Multiple plugins contribute distinct sections without overwriting each other
- **GIVEN** an active session has both a mode plugin writing `sections.plugin_mode` and another plugin writing `sections.workspace_memory`
- **WHEN** `before_agent_start` runs for a turn
- **THEN** the final head system prompt contains the base prompt, the `plugin_mode` section, and the `workspace_memory` section in deterministic order without either plugin erasing the other

#### Scenario: Turning off dynamic sections removes the section on the next turn
- **GIVEN** a plugin previously injected a named section on turn 1
- **WHEN** the plugin deletes that named section on turn 2 and no other dynamic plugin section remains
- **THEN** the coalescing handler clears `forceSystemPrompt` and omits the removed section from turn 2's system prompt

### Requirement: Coalescing preserves new dynamic sections even if an earlier handler set forceSystemPrompt
If an earlier extension handler explicitly assigned `forceSystemPrompt` and a later extension added named dynamic sections, the host coalescing step SHALL append those newly added dynamic sections in deterministic order rather than silently dropping them, without duplicating previously appended sections across turns.

#### Scenario: Explicit forceSystemPrompt does not silently drop a later plugin section
- **GIVEN** extension A sets `forceSystemPrompt` to a custom prompt string during `before_agent_start`
- **AND** extension B subsequently sets `sections.workspace_memory` during the same `before_agent_start`
- **WHEN** the host coalescing handler runs at the end of `before_agent_start`
- **THEN** the resulting head system prompt preserves extension A's prompt and includes extension B's section once

### Requirement: Sessions without dynamic plugin sections avoid unnecessary prompt folding
When no dynamic plugin or mode sections are present and no extension explicitly set `forceSystemPrompt`, the host SHALL NOT force-flatten the system prompt, preserving native Pi section rendering and prefix prompt caching.

#### Scenario: Plain session without dynamic plugin sections leaves forceSystemPrompt unset
- **GIVEN** an active session has no active plugin mode and no plugin contributing dynamic prompt sections
- **WHEN** `before_agent_start` completes
- **THEN** `event.systemPromptOptions.forceSystemPrompt` remains unset
