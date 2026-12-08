/** Perform arithmetic with explicit operations and finite-number checks. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { InputError } from "../errors.js";
import { textResult } from "./result.js";

/** Plain arithmetic; invalid numbers, division by zero and overflow are input errors. */
function calculate(
  a: number,
  b: number,
  operation: "add" | "subtract" | "multiply" | "divide",
): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new InputError("Enter finite numbers.");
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
      throw new InputError("The divisor must not be zero.");
    }
    result = a / b;
  }
  if (!Number.isFinite(result)) {
    throw new InputError("The result is outside the supported numeric range.");
  }
  return result;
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
    // An input error rejects the promise; the tool wrapper turns it into a result.
    return new Promise((resolve) => resolve(textResult(String(calculate(a, b, operation)))));
  },
);
