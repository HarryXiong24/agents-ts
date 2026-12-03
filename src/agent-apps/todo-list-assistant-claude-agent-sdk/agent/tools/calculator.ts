/** Perform arithmetic with explicit operations and finite-number checks. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { errorResult, textResult } from "./result.js";

/** Plain arithmetic; a returned string is an error message for the model. */
export function calculate(
  a: number,
  b: number,
  operation: "add" | "subtract" | "multiply" | "divide",
): number | string {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return "Enter finite numbers.";
  }
  // Explicit branches keep the code readable without evaluating generated code.
  let result: number;
  if (operation === "add") {
    result = a + b;
  } else if (operation === "subtract") {
    result = a - b;
  } else if (operation === "multiply") {
    result = a * b;
  } else {
    if (b === 0) {
      return "The divisor must not be zero.";
    }
    result = a / b;
  }
  return Number.isFinite(result) ? result : "The result is outside the supported numeric range.";
}

/**
 * The description is the model-visible contract. The SDK checks arguments
 * against the zod shape before the handler runs.
 */
export const calculateTool = tool(
  "calculate",
  `Add, subtract, multiply, or divide two numbers, including todo estimates.

a is the first number; b is the second number.
operation must be add, subtract, multiply, or divide.
Example: seven 45-minute tasks use a=45, b=7, operation="multiply".
Perform one operation per call; use the result in subsequent calls as needed.
Nonfinite values, division by zero and numeric overflow are input errors.`,
  {
    a: z.number(),
    b: z.number(),
    operation: z.enum(["add", "subtract", "multiply", "divide"]),
  },
  ({ a, b, operation }) => {
    console.log(`Tool: Calculating ${a} ${operation} ${b}.`);
    const result = calculate(a, b, operation);
    return Promise.resolve(
      typeof result === "string" ? errorResult(result) : textResult(String(result)),
    );
  },
);
