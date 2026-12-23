#!/usr/bin/env node
/**
 * scripts/session-start.mjs — what a Claude Code session is told when it opens in the studio (the SessionStart hook). A session the
 * launcher started has its task in its first message already: it gets one fixed line, so its cached beginning stays the same.
 */
import { statusText, status } from '../harness/digest.mjs';

if (process.env.STUDIO_ROLE && process.env.STUDIO_LOCK_OWNER)
  console.log('Session start: launched by the studio; your first message has your task.');
else console.log(`${statusText(status())}\n\nThe rules: AGENTS.md. A task to work on: npm run task -- next`);
