/** Get the local date and time for current and relative-date requests. */

import { tool } from "@langchain/core/tools";
import { z } from "zod";

/** Format the computer's local time as YYYY-MM-DD HH:MM:SS. */
export function formatLocalTime(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  );
}

export const getCurrentTime = tool(
  () => {
    console.log("Tool: Getting the current local time.");
    return formatLocalTime();
  },
  {
    name: "get_current_time",
    description: "Get the computer's local date and time for current or relative dates.",
    schema: z.object({}),
  },
);
