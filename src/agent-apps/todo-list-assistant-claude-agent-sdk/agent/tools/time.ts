/** Get the local date and time for current and relative-date requests. */

import { tool } from "@anthropic-ai/claude-agent-sdk";

import { textResult } from "./result.js";

/** Format the computer's local time as YYYY-MM-DD HH:MM:SS. */
export function formatLocalTime(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  );
}

export const getCurrentTimeTool = tool(
  "get_current_time",
  "Get the computer's local date and time for current or relative dates.",
  {},
  () => {
    console.log("Tool: Getting the current local time.");
    return Promise.resolve(textResult(formatLocalTime()));
  },
);
